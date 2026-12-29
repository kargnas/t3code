import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { delayAtomUpdates } from "./delayedAtomUpdates.ts";

it("tells a subscriber once of what changed meanwhile, and at once when the delay ends", () => {
  vi.useFakeTimers();
  const source = AtomRegistry.make();
  const atom = Atom.make(0).pipe(Atom.keepAlive);
  const { registry, setDelay } = delayAtomUpdates(source);
  const heard: Array<number> = [];
  const gone: Array<number> = [];
  registry.subscribe(atom, (value) => heard.push(value), { immediate: true });
  const leave = registry.subscribe(atom, (value) => gone.push(value));

  registry.set(atom, 1);
  expect(heard).toEqual([0, 1]);

  setDelay(1_000);
  source.set(atom, 2);
  source.set(atom, 3);
  leave();
  expect(registry.get(atom)).toBe(3);
  expect(heard).toEqual([0, 1]);
  vi.advanceTimersByTime(1_000);
  expect(heard).toEqual([0, 1, 3]);

  source.set(atom, 4);
  setDelay(0);
  expect(heard).toEqual([0, 1, 3, 4]);
  expect(gone).toEqual([1]);
  vi.useRealTimers();
});

it("tells of steady changes ever more rarely, and of the first after a quiet time soon again", () => {
  vi.useFakeTimers();
  const source = AtomRegistry.make();
  const atom = Atom.make(0).pipe(Atom.keepAlive);
  const { registry, setDelay } = delayAtomUpdates(source);
  setDelay(1_000);
  let second = 0;
  const heardAt: Array<number> = [];
  registry.subscribe(atom, () => heardAt.push(second));
  const changeEverySecondFor = (seconds: number) => {
    for (const end = second + seconds; second < end;) {
      second += 1;
      source.set(atom, second);
      vi.advanceTimersByTime(1_000);
    }
  };

  changeEverySecondFor(30);
  expect(heardAt).toEqual([1, 3, 7, 15, 23]);

  vi.advanceTimersByTime(16_000);
  heardAt.length = 0;
  changeEverySecondFor(1);
  expect(heardAt).toEqual([31]);
  vi.useRealTimers();
});
