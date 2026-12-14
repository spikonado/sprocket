import { AGENT_DECIDE_OPTION_ID, type AgentQuestionAnswer } from '@convex/lib/agentQuestions';
import { demoProject } from '../demo-project';
import { image, prompt, say, type Step, think, tool, work } from '../rows';
import type { DemoThread } from '../types';
import cueForward from './assets/cue-forward.webp?url';
import cuePalette from './assets/cue-palette-strip.webp?url';
import cueStart from './assets/cue-start.webp?url';
import cueStopBefore from './assets/cue-stop-before-recolor.webp?url';
import rvizSteering from './assets/rviz-steering.webp?url';
import wiring from './navisteer.wiring.json?raw';

const WIRING = 'docs/hardware/navisteer.wiring.json';
const OVERLAY = 'navisteer_firmware/boards/xiao_esp32s3_procpu.overlay';
const NAV2 = 'navisteer_navigation/config/nav2.yaml';

const WEST_BUILD = 'west build -p always -b xiao_esp32s3/esp32s3/procpu .';
const WEST_FLASH = 'west flash --esp-device /dev/ttyACM0';
const CONSOLE = 'stty -F /dev/ttyACM0 115200 raw -echo; timeout 20 cat /dev/ttyACM0';

const GAZEBO_TESTS =
	'LIBGL_ALWAYS_SOFTWARE=1 xvfb-run -a colcon test --return-code-on-test-failure && colcon test-result --verbose';

const flash: DemoThread = {
	id: 'navisteer-flash',
	title: 'Flash the robot and fix the LiDAR',
	model: 'gpt-6.1-sol',
	effort: 'high',
	minutesAgo: 18,
	steps: [
		prompt(
			"Build and upload the firmware to the robot. It's plugged in. Check that everything works. The LiDAR might not, so try swapping its RX and TX pins."
		),
		work(
			think(
				'Reading the firmware setup',
				'`navisteer_firmware/` is a Zephyr app with zenoh-pico, built with `west` for the XIAO ESP32S3. The console is the native USB Serial/JTAG port. The robot publishes state and LiDAR scans to a `zenohd` router on this laptop at port 7447, and ROS 2 picks them up from there.'
			),
			tool('exec_cmd', 'ls /dev/serial/by-id && ls /dev/ttyACM*'),
			tool('exec_cmd', 'cd navisteer_firmware && nix develop -c bash prepare.sh'),
			tool('exec_cmd', WEST_BUILD),
			tool('exec_cmd', WEST_FLASH),
			tool('exec_cmd', CONSOLE),
			think(
				'Reading the console',
				'Two separate failures:\n\n```\n<inf> navisteer: IPv4 ready; connecting to Zenoh at 192.0.2.5:7447\n<err> zenoh_transport: Failed to open Zenoh session!\n<wrn> navisteer: Zenoh connection failed; retrying\n<wrn> lidar: LiDAR scan did not start; retrying\n```\n\nThe Zenoh one is the network: `zenohd` is listening, but the laptop firewall drops TCP 7447. The LiDAR one repeats every 2.5 s, so the sensor never answers. Try the RX/TX swap as a test image first, without touching the board file.'
			),
			tool('exec_cmd', 'sudo iptables -I INPUT -p tcp --dport 7447 -j ACCEPT'),
			tool('apply_patch', '/tmp/navisteer-lidar-swapped.overlay'),
			tool(
				'exec_cmd',
				`${WEST_BUILD} -- -DEXTRA_DTC_OVERLAY_FILE=/tmp/navisteer-lidar-swapped.overlay && ${WEST_FLASH}`
			),
			tool('exec_cmd', CONSOLE),
			think(
				'Scans start, then stop',
				'With the pins swapped, the console shows `<inf> lidar: LiDAR scanning`, then `<wrn> lidar: LiDAR scans stopped; restarting the sensor` half a second later. The driver resets the sensor if no scan arrives within 500 ms, but the A1M8 takes up to 2 s to spin up. So the swap was right, and the watchdog was killing the motor before the first full scan.'
			),
			tool('apply_patch', `${OVERLAY}\nnavisteer_firmware/src/lidar.c`),
			tool('exec_cmd', `${WEST_BUILD} && ${WEST_FLASH}`),
			tool('exec_cmd', 'west build -b native_sim tests/host -t run'),
			tool('exec_cmd', 'ros2 launch navisteer robot_launch.yaml rviz:=false'),
			tool('exec_cmd', 'ros2 run navisteer link_rate --seconds 60'),
			think(
				'Checking the rates',
				'`second=636 states=75 scans=8 bins=159 steering=-0.0102365 wheel=30.6619`. Over a minute: 75 state packets/s and 7.0 to 7.3 scans/s, with about 180 of 360 bins valid and the nearest return at 34 cm. Servo feedback followed left, right and centre commands. One servo voltage fault showed up and cleared on its own.'
			),
			tool('apply_patch', WIRING),
			tool('bind_artifact', WIRING),
			tool(
				'exec_cmd',
				'git switch -c fix/lidar-scans && git commit -am "fix(firmware): Restore LiDAR scans and watch blocked transport" && git push -u origin fix/lidar-scans && gh pr create --fill'
			),
			tool('link_prs', 'github.com/maker/navisteer#42'),
			tool('poll_pr', 'maker/navisteer#42: checksFailed (ros), 3 passed'),
			tool('exec_cmd', 'gh run view 19784412063 --log-failed | grep -E "FAILED|Error|died"'),
			think(
				'Reading the CI failure',
				'The `ros` job failed in the Gazebo Obstacle scenario with `ros_gz_container` exiting -11. This PR only touches firmware and docs, so it cannot change that test. Rerun the failed job before blaming the code.'
			),
			tool('exec_cmd', 'gh run rerun 19784412063 --failed'),
			tool('poll_pr', 'maker/navisteer#42: checksFinished, 4 passed')
		),
		say(`Everything is running. The firmware flashes and connects to the router, and the LiDAR scans at about 7 scans/s. Your guess was right: RX and TX were swapped.

| Check | Result |
| --- | --- |
| Flash | Verified by read-back hash |
| Host tests | 9 of 9 pass |
| Zenoh link | 75 state packets/s |
| LiDAR | 7.0 to 7.3 scans/s, about 180 of 360 bins valid |
| Steering servo | Follows left, right and centre commands |

Three things were wrong:

- **RX and TX.** The board file had the LiDAR's TX on the XIAO's TX. I swapped them in \`${OVERLAY}\`.
- **Startup reset.** The driver restarted the sensor after 500 ms with no scan, but the A1M8 needs up to 2 s to spin up. It now waits 2 s.
- **Firewall.** The laptop dropped TCP 7447. I added a rule for this session only and didn't turn the firewall off. To keep it after a reboot, open 7447 in your firewall config.

The wiring diagram labelled the LiDAR pins from the sensor's side, which is how the swap crept in. It now labels them from the XIAO's side:

artifact:wiring

[maker/navisteer#42](https://github.com/maker/navisteer/pull/42) is open and all 4 checks pass. The \`ros\` job failed once with a Gazebo segfault in a scenario this PR can't affect, and passed on rerun.

I wouldn't call the hardware reliable yet. The 5 V supply hasn't been scoped under load, and one servo voltage fault appeared during the run. It cleared by itself, but it points at the shared supply. Seven scans a second is also slow for a robot walking next to a person.`)
	]
};

const center: DemoThread = {
	id: 'navisteer-center',
	title: 'Center the steering on arrival',
	model: 'gpt-6.3-astra',
	effort: 'medium',
	settled: true,
	minutesAgo: 60 * 7,
	steps: [
		prompt(
			'Pull the latest main, then make the front wheel center itself when the robot reaches its destination.'
		),
		work(
			tool(
				'exec_cmd',
				'git fetch origin && git worktree add -b fix/center-steering-on-goal .worktrees/center-steer origin/main'
			),
			tool('set_cwd', '.worktrees/center-steer'),
			tool('exec_cmd', "rg -n 'center|reached|cmd_vel_timeout' navisteer_control/src"),
			tool('exec_cmd', 'sed -n 80,170p navisteer_control/src/steering_controller.cpp'),
			think(
				'Finding the cause',
				"Nav2 sends one zero command when the goal is reached and then goes quiet. The controller keeps the last steering angle, and the hardware interface writes it to the robot every cycle at 100 Hz. The firmware does center the wheel after 500 ms without commands, but the host never stops sending, so that never runs. Center in the controller once there is no recent valid command. Keep holding on a fresh zero-speed stop from Collision Monitor, so the wheel doesn't swing while something is in the way."
			),
			tool('apply_patch', 'navisteer_control/src/steering_controller.cpp'),
			tool('exec_cmd', 'colcon build --symlink-install --packages-select navisteer_control'),
			tool(
				'exec_cmd',
				'colcon test --packages-select navisteer_control --return-code-on-test-failure'
			),
			think(
				'A unit test fails',
				'"a backward clock jump invalidates the old command" now expects a held angle, but the new behaviour centers. Centering is the intended result after a clock reset, so the expectation is the thing to change.'
			),
			tool(
				'apply_patch',
				'navisteer_control/test/test_steering_controller.cpp\nnavisteer/test/test_gazebo.py'
			),
			tool(
				'exec_cmd',
				'colcon test --packages-select navisteer_control --return-code-on-test-failure'
			),
			tool('exec_cmd', 'xvfb-run -a colcon test --return-code-on-test-failure'),
			think(
				'Gazebo crashed',
				'`process has died [... exit code -11]` for `ros_gz_container`. That is the renderer, not the test. CI runs Gazebo with `LIBGL_ALWAYS_SOFTWARE=1`, so do the same here.'
			),
			tool('exec_cmd', GAZEBO_TESTS),
			tool(
				'exec_cmd',
				'git stash push navisteer_control/src && LIBGL_ALWAYS_SOFTWARE=1 xvfb-run -a python -m pytest navisteer/test/test_gazebo.py -q -k arrival; git stash pop'
			),
			tool('read_skill', '$cleanup'),
			tool(
				'spawn_subagent',
				'Run /cleanup on the diff in .worktrees/center-steer. Report what you change.'
			),
			tool('poll_subagent', 'Cleanup pass'),
			tool('exec_cmd', 'nix develop -c prek run -a'),
			tool(
				'exec_cmd',
				'git commit -am "fix(control): Center steering when commands expire" && git push -u origin fix/center-steering-on-goal && gh pr create --fill'
			),
			tool('link_prs', 'github.com/maker/navisteer#60'),
			tool('poll_pr', 'maker/navisteer#60: merged')
		),
		say(`The front wheel now centers once the robot reaches its goal. [maker/navisteer#60](https://github.com/maker/navisteer/pull/60) is merged.

Nav2 sends one zero command at the goal and then stops. The controller held the last angle and the host kept writing it at 100 Hz, so the firmware's own 500 ms centering never ran. The controller now centers when it has no recent valid command: none for 0.5 s, a malformed one, or a clock reset. It still holds the angle on a fresh zero-speed stop from Collision Monitor, so the wheel doesn't swing toward an obstacle.

${image('Navisteer in RViz with the front wheel steered', rvizSteering)}

| Test | Result |
| --- | --- |
| Controller unit tests | 5 of 5 pass |
| Whole workspace, Gazebo included | 52 tests, 0 failures, about 4 min |
| New arrival check without the fix | Fails at \`test_gazebo.py:161\` |

The last row is the negative control: I stashed the controller change and ran the new Gazebo check, which failed as it should. One existing unit test expected a held angle after a backward clock jump. I changed it to expect centering, since that is the point of the fix.

Gazebo segfaulted on the first local run. That was hardware rendering, and the tests pass with software GL as in CI. Greptile reviewed 5/5 with no comments.`)
	]
};

const FOOTPRINT_QUESTION =
	'Take the cane and the person out of the stop zone only, or out of planning too?';

function answerFootprint(answer: AgentQuestionAnswer): Step[] {
	const both = answer.optionId === 'both';
	const stopOnly = answer.optionId === 'stop-zone' || answer.optionId === AGENT_DECIDE_OPTION_ID;

	if (!both && !stopOnly)
		return [
			say(
				"I couldn't map that answer to a footprint change, so I left both footprints as they are. Tell me which one to change and I'll open the PR."
			)
		];

	const scope = both
		? 'Planning and Collision Monitor both use the robot-only footprint now. Planning keeps 2.5 cm of padding, and Collision Monitor has none.'
		: 'Collision Monitor uses the robot-only footprint now. Planning still uses the footprint with the cane and the person, so routes keep room for them.';

	const decided =
		answer.optionId === AGENT_DECIDE_OPTION_ID
			? 'You left it to me, so I changed only the stop zone. Planning around the person is the cheaper margin to keep.\n\n'
			: '';

	return [
		work(
			tool('apply_patch', NAV2),
			tool(
				'exec_cmd',
				'LIBGL_ALWAYS_SOFTWARE=1 xvfb-run -a python -m pytest navisteer/test/test_gazebo.py -q'
			),
			tool(
				'exec_cmd',
				'git switch -c fix/robot-only-footprint && git commit -am "fix(navigation): Use a robot-only footprint" && git push -u origin fix/robot-only-footprint && gh pr create --fill'
			),
			tool('link_prs', 'github.com/maker/navisteer#58')
		),
		say(`${decided}[maker/navisteer#58](https://github.com/maker/navisteer/pull/58) is open. ${scope}

The robot-only footprint is 25.1 × 27 cm around the rear axle: \`[[0.186, 0.135], [0.186, -0.135], [-0.065, -0.135], [-0.065, 0.135]]\`. The 3 Gazebo scenarios pass.

With zero stop margins the robot only stops once an obstacle is inside its own outline. Sensor delay and braking distance aren't covered, and nothing protects the person's feet. That is fine for the simulator, but I wouldn't run it next to a person.`)
	];
}

const footprint: DemoThread = {
	id: 'navisteer-footprint',
	title: 'Remove the Collision Monitor margins',
	model: 'claude-opus-5-5',
	effort: 'high',
	minutesAgo: 60 * 3,
	steps: [
		prompt(
			'Remove the Collision Monitor stop margins. The robot keeps stopping with "Robot to stop due to VelocityPolygonStop polygon" when nothing is close.'
		),
		work(
			tool('exec_cmd', "rg -n 'VelocityPolygonStop|velocity_polygon|collision_monitor' ."),
			tool('exec_cmd', `sed -n 140,220p ${NAV2}`),
			think(
				'Reading the stop zone',
				'The message comes from Nav2 Collision Monitor. `VelocityPolygonStop` stops the robot when a scan point falls inside a polygon that grows with speed: 20 cm ahead, 5 cm on each side, and 20 cm at both ends near zero speed. Removing the margins leaves the bare footprint as the stop zone.'
			),
			tool('apply_patch', NAV2),
			tool(
				'exec_cmd',
				'git switch -c fix/collision-margins && git commit -am "fix(navigation): Remove collision stop margins" && git push -u origin fix/collision-margins && gh pr create --fill'
			),
			tool('link_prs', 'github.com/maker/navisteer#57'),
			tool('poll_pr', 'maker/navisteer#57: checksFailed (ros), 3 passed'),
			tool('exec_cmd', 'gh run view 19790275518 --log-failed | grep -E "FAILED|assert"'),
			think(
				'Reading the CI failure',
				"`test_obstacle_stop`: the robot stopped at x = 0.581 m, but the test allows at most 0.5 m. That is my change working as intended. Without the margins the robot gets closer before stopping. I should have run the Gazebo tests before pushing. The test's limit was set for the padded zone, so it needs the new distance."
			),
			tool('apply_patch', 'navisteer/test/test_gazebo.py'),
			tool(
				'exec_cmd',
				'LIBGL_ALWAYS_SOFTWARE=1 xvfb-run -a python -m pytest navisteer/test/test_gazebo.py -q'
			),
			tool(
				'exec_cmd',
				'git commit -am "test(navigation): Adjust stop distance for unpadded footprint" && git push'
			),
			tool('poll_pr', 'maker/navisteer#57: checksFinished, 4 passed; greptile-apps approved 5/5')
		),
		say(`The margins are gone in [maker/navisteer#57](https://github.com/maker/navisteer/pull/57), and all 4 checks pass.

CI failed first, and that was my miss. The obstacle test now stops the robot at x = 0.581 m, past the old 0.5 m limit, because the stop zone no longer reaches 20 cm ahead. I hadn't run the Gazebo tests before pushing. The second commit moves the limit for the unpadded zone.

It still stops for obstacles, but later. Nothing now covers sensor delay or braking distance, so the robot can reach an obstacle before it stops. I wouldn't call zero margin enough for use next to a person.`),
		prompt(
			'Also take the cane and the visually impaired person out of the footprint. Only the robot.'
		),
		work(
			tool('exec_cmd', `rg -n 'footprint' ${NAV2} navisteer_description`),
			think(
				'Two footprints',
				'The footprint is used twice. The costmaps use it for planning, so routes leave room for the person. Collision Monitor uses it to decide when to stop. "Only the robot" could mean either one, and they fail in different ways: removing the person from planning sends routes past furniture at the person\'s hip. Ask which.'
			),
			tool('ask_question', FOOTPRINT_QUESTION)
		),
		say(
			'The footprint does two jobs. Planning uses it to keep routes wide enough for the person, and Collision Monitor uses it to decide when to stop. Should I take the cane and the person out of the stop zone only, or out of planning too?'
		)
	],
	question: {
		questionId: 'navisteer-footprint-scope',
		question: FOOTPRINT_QUESTION,
		options: [
			{ id: 'stop-zone', label: 'Stop zone only' },
			{ id: 'both', label: 'Stop zone and planning' }
		],
		continueWith: answerFootprint
	}
};

const CUE_SERVER = 'navisteer_cues/navisteer_cues/cue_server.py';
const CUE_PAGE = 'navisteer_cues/web/index.html';

const cues: DemoThread = {
	id: 'navisteer-cues',
	title: 'Phone page for navigation cues',
	model: 'claude-opus-5-5',
	effort: 'high',
	settled: true,
	minutesAgo: 60 * 28,
	steps: [
		prompt(
			'Make a page the person can open on their phone. It should say "Go forward" or "Go backward" every 5 seconds while the robot moves, "Stop" when it stops, and "Reached destination" at the end. Suggest anything else it should do.'
		),
		work(
			think(
				'Planning the page',
				'Cues come from Nav2: goal status gives "Reached destination", and the sign of the commanded speed gives forward, backward or stop. A small `cue_server` node can serve one HTML page and push cues over server-sent events, so the phone needs no app. iOS Safari only allows speech if the first utterance happens inside a tap, so the whole screen is one "Tap to start guidance" button that says "Guidance started".'
			),
			tool('exec_cmd', 'git worktree add -b feat/phone-cues .worktrees/phone-cues origin/main'),
			tool('set_cwd', '.worktrees/phone-cues'),
			tool('read_skill', '$agent-browser'),
			tool('apply_patch', `${CUE_SERVER}\n${CUE_PAGE}\nnavisteer_cues/test/test_select_cue.py`),
			tool(
				'exec_cmd',
				'colcon build --packages-select navisteer_cues && colcon test --packages-select navisteer_cues'
			),
			tool('exec_cmd', 'python3 -m navisteer_cues.mock_feed --port 8090'),
			tool(
				'exec_cmd',
				'agent-browser set viewport 390 760 && agent-browser open http://127.0.0.1:8090/ && agent-browser screenshot /tmp/cues/start.png'
			),
			tool(
				'exec_cmd',
				'agent-browser find role button click --name "Tap to start guidance" && agent-browser wait --text "Go forward" && agent-browser screenshot /tmp/cues/forward.png'
			),
			tool('parse_file', '/tmp/cues/forward.png'),
			tool('exec_cmd', 'agent-browser eval --stdin < /tmp/cues/read-speech-log.js'),
			think(
				'Reading the speech log',
				'`0.0s Guidance started`, `5.2s Go forward`, `10.2s Go forward`, `15.2s Go forward`, `17.2s Stop`, `29.2s Go backward`. The repeats land 5 s apart and Stop is spoken as soon as it arrives. Now kill the feed to check that the page notices.'
			),
			tool('control_cmd', 'terminate python3 -m navisteer_cues.mock_feed'),
			tool(
				'exec_cmd',
				'agent-browser wait 4000 && agent-browser eval --stdin < /tmp/cues/read-speech-log.js'
			),
			tool(
				'exec_cmd',
				'ros2 launch navisteer simulation_launch.yaml gui:=false rviz:=false cue_port:=8090'
			),
			tool('exec_cmd', 'curl -sN http://127.0.0.1:8090/events | head -20'),
			tool('exec_cmd', 'nix develop -c prek run -a'),
			tool(
				'exec_cmd',
				'git commit -am "feat(cues): Add phone cue page" && git push -u origin feat/phone-cues && gh pr create --title "feat(cues): Add phone cue page" --body-file /tmp/cues/body.md --attach /tmp/cues/start.png --attach /tmp/cues/forward.png'
			),
			tool('link_prs', 'github.com/maker/navisteer#55'),
			tool(
				'poll_pr',
				'maker/navisteer#55: checksFailed (run_prek), 3 passed; 3 new comments from greptile-apps'
			),
			tool('exec_cmd', "gh run view 19802213907 --log-failed | grep -E 'hook id|Failed|==>'"),
			think(
				'Reading the failures',
				'`run_prek` failed on codespell: `navisteer_cues/web/index.html:212: occured ==> occurred`. My typo, in a comment. It passed locally because my prek run started before that edit.\n\nGreptile left 3 comments:\n\n1. The hidden status panel still takes up space, so the page is two screens tall at 390 × 760. Right, the page should never scroll.\n2. The page speaks "Connection lost" on every reconnect attempt. Right, it should say it once.\n3. Save the last cue in `localStorage` so a reload shows it at once. No. After a reload that cue may be stale, and a stale "Go forward" while the robot has stopped is the worst thing this page can say. It should show "Connecting" until the server sends a fresh cue.' // codespell:ignore occured
			),
			tool('apply_patch', CUE_PAGE),
			tool(
				'exec_cmd',
				'nix develop -c prek run -a && colcon test --packages-select navisteer_cues'
			),
			tool('exec_cmd', 'agent-browser eval "document.documentElement.scrollHeight"'),
			tool(
				'exec_cmd',
				'git commit -am "fix(cues): Keep the page one screen tall and announce lost connections once" && git push'
			),
			tool(
				'exec_cmd',
				'gh api graphql -f query=\'query { repository(owner:"maker", name:"navisteer") { pullRequest(number:55) { reviewThreads(first:20) { nodes { id isResolved path comments(first:5) { nodes { databaseId author { login } body } } } } } } }\''
			),
			tool(
				'exec_cmd',
				'gh api repos/maker/navisteer/pulls/55/comments/2671043381/replies -f body=\'Not changing this. After a reload the saved cue may be stale, and showing "Go forward" while the robot has stopped is worse than showing nothing. The page shows "Connecting" until the server sends a fresh cue.\''
			),
			tool('exec_cmd', "gh pr comment 55 --body '@greptileai review'"),
			tool(
				'poll_pr',
				'maker/navisteer#55: checksFinished, 4 passed; greptile-apps 5/5, 0 unresolved'
			)
		),
		say(`The cue page is up in [maker/navisteer#55](https://github.com/maker/navisteer/pull/55). All 4 checks pass and Greptile re-reviewed at 5/5 with nothing unresolved.

${image('Start screen: Tap to start guidance', cueStart)} ${image('Forward cue: Go forward in black on green', cueForward)}

The whole screen is one button. The first tap says "Guidance started", which iOS Safari needs before it will speak. After that the page speaks each cue, repeats forward and backward every 5 s, and vibrates on Android. In the browser the speech log read \`5.2s Go forward\`, \`10.2s Go forward\`, \`15.2s Go forward\`, \`17.2s Stop\`. When I killed the feed it said "Connection lost. Stop." once, after 3 s, and recovered when the feed came back. A 2 m goal in the Gazebo house sent the right cues end to end, and the 9 cue tests pass.

| Review comment | Decision | Commit |
| --- | --- | --- |
| Hidden panel makes the page two screens tall | Fixed, now one screen | \`4c1e9a2\` |
| "Connection lost" repeats on every retry | Fixed, said once | \`4c1e9a2\` |
| Save the last cue for reloads | Declined: a stale "Go forward" is worse than "Connecting" | |

CI first failed on a typo I left in a comment, which codespell caught.

Ideas for next:

- Keep the screen awake while guiding, with the Wake Lock API.
- Let the person tap again to repeat the current cue.
- Make it installable to the home screen. That needs HTTPS, so it needs a decision on how to serve it.

I haven't tested it on a real phone or with a screen reader yet.`),
		prompt(
			'What colour the phone shows really matters for visually impaired people. Stop is dark green right now. It should be red.'
		),
		work(
			think(
				'Choosing the colours',
				`Stop is \`#3a6b35\` with white text. Dark green next to a bright green forward cue reads as "go" to most people. Use one strong hue per cue, and pick black or white text by contrast:

- forward \`#00c853\` with black text, 9.4:1
- backward \`#ffd600\` with black text, 14.9:1
- stop \`#d50000\` with white text, 5.5:1
- arrived \`#0047ff\` with white text, 6.3:1

All four pass WCAG AA for large text, and red and green also differ in lightness, which helps with red-green colour blindness.`
			),
			tool('apply_patch', CUE_PAGE),
			tool(
				'exec_cmd',
				'for cue in start forward backward stop arrived; do agent-browser open "http://127.0.0.1:8090/?preview=$cue" && agent-browser screenshot /tmp/cues/$cue.png; done'
			),
			tool(
				'exec_cmd',
				'magick /tmp/cues/{icon,start,forward,backward,stop,arrived}.png +append /tmp/cues/palette.png'
			),
			tool('parse_file', '/tmp/cues/palette.png'),
			tool(
				'exec_cmd',
				'git commit -am "fix(cues): Show Stop in red" && git push && gh pr comment 55 --body-file /tmp/cues/palette.md --attach /tmp/cues/palette.png'
			)
		),
		say(`Stop is red now. Before, it looked like this:

${image('Old Stop screen in dark green', cueStopBefore)}

${image('New palette: app icon, start screen, forward green, backward yellow, stop red, arrived blue', cuePalette)}

| Cue | Background | Text | Contrast |
| --- | --- | --- | --- |
| Go forward | \`#00c853\` green | Black | 9.4:1 |
| Go backward | \`#ffd600\` yellow | Black | 14.9:1 |
| Stop | \`#d50000\` red | White | 5.5:1 |
| Reached destination | \`#0047ff\` blue | White | 6.3:1 |
| Connection lost | \`#d50000\` red | White | 5.5:1 |

The browser's theme colour follows the cue too, so the status bar matches. I posted the palette on the PR. Colour is never the only signal: every cue is also spoken and written in large text.`)
	]
};

export const navisteer = demoProject({
	name: 'navisteer',
	files: {
		'README.md': `# Navisteer

A ROS 2 robotic cane prototype. A person pushes it, and it steers its front wheel toward a goal. The only actuator is the steering servo.

**Status:** prototype. It is not ready to use as a mobility aid. Collision Monitor has no stop margins, the 5 V supply hasn't been measured under load, and the LiDAR scans at about 7 Hz.

| Part | Model |
| --- | --- |
| Controller | Seeed XIAO ESP32S3, Zephyr with zenoh-pico |
| LiDAR | SLAMTEC RPLIDAR A1M8 |
| Steering | Waveshare SC09 servo on a Bus Servo Adapter (A) |
| Odometry | Quadrature encoder on the rear-left wheel |

- \`navisteer_firmware/\`: Zephyr app. \`west build -b xiao_esp32s3/esp32s3/procpu .\`
- \`navisteer_control/\`: ros2_control steering controller and hardware interface
- \`navisteer_navigation/\`: SLAM Toolbox and Nav2 config
- \`navisteer_gz/\`: Gazebo worlds. \`ros2 launch navisteer simulation_launch.yaml\`
- \`navisteer_cues/\`: phone cue page
- \`docs/hardware/navisteer.wiring.json\`: bench wiring
`,
		[WIRING]: wiring,
		[OVERLAY]: `/* The LiDAR's TX goes to the XIAO's D0 and its RX to D1. */
&pinctrl {
	uart1_lidar: uart1_lidar {
		group1 {
			pinmux = <UART1_TX_GPIO2>;
			output-high;
		};
		group2 {
			pinmux = <UART1_RX_GPIO1>;
			bias-pull-up;
		};
	};
};

&uart1 {
	status = "okay";
	current-speed = <115200>;
	pinctrl-0 = <&uart1_lidar>;
	pinctrl-names = "default";
};
`
	},
	artifacts: [{ key: 'wiring', title: 'navisteer.wiring.json', path: WIRING }],
	threads: [flash, footprint, center, cues]
});
