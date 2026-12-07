import { describe, expect, it, vi } from 'vitest';
import type { PanoMetadata } from '../core/types';
import { DEMO_ROUTE, DEMO_SPEED_MPS, DemoPlayer, type DemoDeps, type DemoSettings } from './DemoPlayer';

// 4 stops 3 m apart along a street (3 m ≈ 0.000027° of latitude).
const STOPS = [0, 1, 2, 3].map((i) => ({ panoId: `s${i}`, lat: 60.17 + i * 0.000027, lng: 24.95 }));
const OWN: DemoSettings = { walk: 'depth', hideRider: true, matchColours: true, motionBlur: true, look: 'cyberpunk', detail: 0.5 };

function setup() {
  let here = 'x';
  const applied: DemoSettings[] = [];
  const d = {
    openRoute: vi.fn(async () => STOPS),
    settings: () => OWN,
    apply: vi.fn((s: DemoSettings) => applied.push(s)),
    prepare: vi.fn(async () => undefined),
    start: vi.fn(async (id: string, yaw: number) => {
      here = id;
      void yaw; // checked through the mock's calls
    }),
    walk: vi.fn(),
    hold: vi.fn(),
    current: () => ({ panoId: here }) as PanoMetadata,
    render: vi.fn(),
  } satisfies DemoDeps;
  const arrive = (id: string): boolean => {
    here = id;
    return player.continue();
  };
  const player = new DemoPlayer(d);
  return { d, player, applied, arrive };
}

describe('DemoPlayer (Stage 4c)', () => {
  it('walks the route stop by stop and gives the owner their settings back', async () => {
    const { d, player, applied, arrive } = setup();
    await player.play('ours');
    expect(d.openRoute).toHaveBeenCalledWith(DEMO_ROUTE, null);
    expect(applied[0]).toMatchObject({ walk: 'depth', hideRider: true, look: null });
    expect(d.start.mock.calls[0]![0]).toBe('s0');
    expect(d.start.mock.calls[0]![1]).toBeCloseTo(0, 0); // looking along the street (north)
    expect(d.hold).toHaveBeenLastCalledWith(true);
    expect(d.walk).toHaveBeenLastCalledWith('s1');

    vi.useFakeTimers();
    expect(arrive('s1')).toBe(true);
    await vi.runAllTimersAsync();
    expect(d.walk).toHaveBeenLastCalledWith('s2');
    expect(d.hold).toHaveBeenLastCalledWith(true);
    arrive('s2');
    await vi.runAllTimersAsync();
    expect(d.walk).toHaveBeenLastCalledWith('s3');
    expect(d.hold).toHaveBeenLastCalledWith(false); // the last step brakes onto the end
    arrive('s3');
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    expect(player.playing).toBe(false);
    // Back to the owner's settings; the demo's look (here the photo) stays on screen.
    expect(applied.at(-1)).toEqual({ ...OWN, look: null });
    expect(arrive('s3')).toBe(false); // no demo: the app walks as usual
  });

  it('the original waits as long as a depth-warp step takes, then cuts', async () => {
    const { d, player, applied, arrive } = setup();
    await player.play('original');
    expect(applied[0]).toMatchObject({ walk: 'jump', hideRider: false, matchColours: false });
    vi.useFakeTimers();
    arrive('s1');
    const stepMs = (3 / DEMO_SPEED_MPS) * 1000;
    await vi.advanceTimersByTimeAsync(stepMs * 0.5);
    expect(d.walk).toHaveBeenLastCalledWith('s1');
    await vi.advanceTimersByTimeAsync(stepMs);
    expect(d.walk).toHaveBeenLastCalledWith('s2');
    player.stop();
    vi.useRealTimers();
  });

  it('stopping halfway lets go of the walk and restores the settings', async () => {
    const { d, player, applied } = setup();
    await player.play('snow');
    expect(d.openRoute).toHaveBeenCalledWith(DEMO_ROUTE, 'snow');
    expect(applied[0]).toMatchObject({ look: 'snow', detail: 0.2 }); // a little photo detail
    player.stop();
    expect(d.hold).toHaveBeenLastCalledWith(false);
    expect(applied.at(-1)).toEqual({ ...OWN, look: 'snow' });
    expect(player.state.playing).toBeNull();
  });

  it('walks the route picked in the card', async () => {
    const { d, player } = setup();
    player.setRoute('demo-corners');
    expect(player.state.route).toBe('demo-corners');
    await player.play('ours');
    expect(d.openRoute).toHaveBeenCalledWith('demo-corners', null);
    player.stop();
  });
});
