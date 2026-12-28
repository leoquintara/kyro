import { describe, expect, it } from 'vitest';
import { cursorTarget } from './cursor-tracking';

describe('cursorTarget', () => {
  it('maps the avatar center to a neutral gaze', () => {
    expect(cursorTarget(240, 40, 480)).toEqual({ x: 0, y: 0 });
  });

  it('clamps cursors anywhere on the desktop to the gaze limits', () => {
    expect(cursorTarget(-900, -500, 480)).toEqual({ x: -1, y: -1 });
    expect(cursorTarget(1800, 1400, 480)).toEqual({ x: 1, y: 1 });
  });
});
