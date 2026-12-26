import { fieldWatch } from './field-watch/project';
import { othello } from './othello/project';
import { robotArm } from './robot-arm/project';
import { rp2350Devboard } from './rp2350-devboard/project';
import { serialCard } from './serial-card/project';

export { DEFAULT_THREAD_ID } from './robot-arm/project';

export const projects = [robotArm, rp2350Devboard, othello, serialCard, fieldWatch];
