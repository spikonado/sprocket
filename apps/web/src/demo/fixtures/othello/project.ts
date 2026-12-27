import { demoProject } from '../demo-project';
import { prompt, say, think, tool, work } from '../rows';
import type { DemoThread } from '../types';
import { playable } from './playable';
import client from './source/client.js?raw';
import page from './source/index.html?raw';
import rules from './source/othello.js?raw';
import tests from './source/othello-test.js?raw';
import server from './source/server.js?raw';

const thread: DemoThread = {
	id: 'othello',
	title: 'Othello website for two players',
	model: 'claude-opus-5-5',
	effort: 'medium',
	minutesAgo: 12,
	result: { artifact: 'game' },
	turns: [
		{
			steps: [
				prompt('Make the othello game as a locally hosted website for me and my friend to play'),
				work(
					think(
						'Planning the game',
						'Two people on one network, so a small Node.js server can hold the board and stream it to both browsers. The rules go in one file that the server and the page share, so a browser can show legal moves and the server can refuse illegal ones. No packages to install.'
					),
					tool(
						'apply_patch',
						'othello.js\nothello.test.js\nserver.js\npublic/index.html\npublic/client.js'
					),
					tool('exec_cmd', 'npm test'),
					tool('exec_cmd', 'node server.js'),
					tool(
						'exec_cmd',
						'agent-browser --session p1 open http://localhost:3000 && agent-browser --session p2 open http://localhost:3000'
					),
					tool('exec_cmd', 'agent-browser --session p1 find label "Row 3, column 4" click'),
					tool('exec_cmd', 'agent-browser --session p2 snapshot -i'),
					tool('parse_file', 'board.png'),
					think(
						'Checking both browsers',
						'Seats, moves, flips and live updates all work across the two browsers. The board runs off short screens, so I will cap its size by the window height too.'
					),
					tool('apply_patch', 'public/index.html'),
					tool('exec_cmd', 'npm test')
				),
				say(`I built the Othello website. I played a few moves in two separate browsers to check it: each browser took a color, moves showed up on the other screen right away, discs flipped correctly, and clicks on illegal squares were blocked.

artifact:game

You play black in this preview, and the page plays white.

Run \`npm start\` to host the real one. It prints the address your friend opens on the same network.

- The server checks every move, so a browser can't make an illegal one.
- Small dots mark your legal moves, and the last move is outlined.
- Passes are automatic, and the game ends when neither player can move.
- It uses only Node.js, with no packages to install. 4 tests cover the rules.`)
			]
		}
	]
};

export const othello = demoProject({
	name: 'othello',
	files: {
		'README.md':
			'# Othello\n\nTwo-player Othello you host on your own computer. No dependencies, just Node.js.\n\n```sh\nnpm start\n```\n\nThe code is on [GitHub](https://github.com/Amronos/othello).\n',
		'othello.js': rules,
		'package.json': `{
  "name": "othello",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "node server.js",
    "test": "node --test"
  }
}
`,
		'othello.test.js': tests,
		'server.js': server,
		'public/client.js': client,
		'public/index.html': page,
		'preview.html': playable
	},
	artifacts: [{ key: 'game', title: 'othello.html', path: 'preview.html' }],
	threads: [thread]
});
