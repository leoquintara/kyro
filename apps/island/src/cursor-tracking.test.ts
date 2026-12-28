import { describe, expect, it } from 'vitest';
import { cursorTarget } from './cursor-tracking';

describe('cursorTarget', () => {
  it('maps the avatar center to a neutral gaze', () => {
    expect(cursorTarget(240, 22, 480)).toEqual({ x: 0, y: 0 });
  });

  it('uses the short upward space available above the top-anchored island', () => {
    expect(cursorTarget(240, 0, 480).y).toBe(-1);
  });

  it('moves down visibly before the cursor reaches the bottom of the desktop', () => {
    expect(cursorTarget(240, 142, 480).y).toBe(0.5);
  });

  it('clamps cursors anywhere on the desktop to the gaze limits', () => {
    expect(cursorTarget(-900, -500, 480)).toEqual({ x: -1, y: -1 });
    expect(cursorTarget(1800, 1400, 480)).toEqual({ x: 1, y: 1 });
  });
});
