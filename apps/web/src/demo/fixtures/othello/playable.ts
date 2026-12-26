import client from './source/client.js?raw';
import page from './source/index.html?raw';
import rules from './source/othello.js?raw';

/** Stands in for `server.js`: the visitor sits as black and the page plays white. */
const SERVER = `
const YOU = 'you';
Object.defineProperty(window, 'localStorage', { value: { player: YOU } });
window.confirm = () => true;
let game = newGame();
let seats = { black: YOU, white: 'page' };
let source;
const publish = () => source?.onmessage?.({ data: JSON.stringify({ game, seats }) });
window.EventSource = class { constructor() { source = this; setTimeout(publish); } };
function answer() {
  setTimeout(() => {
    if (game.winner || game.turn !== 'white' || seats.white !== 'page') return;
    const corner = ([r, c]) => (r % 7 === 0 && c % 7 === 0 ? 100 : 0);
    const gain = (move) => corner(move) + score(play(game, ...move).board).white;
    const best = legalMoves(game.board, 'white').sort((a, b) => gain(b) - gain(a))[0];
    game = play(game, ...best);
    publish();
    answer();
  }, 700);
}
window.fetch = async (url, { body }) => {
  const { color, row, col } = JSON.parse(body);
  if (url === '/move') game = play(game, row, col);
  if (url === '/reset') game = newGame();
  if (url === '/sit') seats[color] = YOU;
  if (url === '/leave') seats[color] = null;
  publish();
  answer();
  return new Response();
};
`;

const withoutModules = (source: string) =>
	source.replace(/^import .*$/gm, '').replace(/^export /gm, '');

/** The preview pane is shorter than a browser window, so the board shrinks to stay in view. */
const FIT = `<style>
h1 { display: none; }
main { width: min(94vw, 560px); padding: 12px 0; }
#board { width: min(100%, 100vh - 190px); margin: 0 auto; }
</style>`;

/** The game's own page and rules in one file, playable without its server. */
export const playable = page
	.replace('</head>', `${FIT}</head>`)
	.replace(
		'<script type="module" src="/client.js"></script>',
		() =>
			`<script type="module">${withoutModules(rules)}${SERVER}${withoutModules(client)}</script>`
	);
