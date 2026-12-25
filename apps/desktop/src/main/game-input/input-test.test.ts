import { afterEach, expect, it, vi } from 'vitest';
import { InputTest } from './input-test';
import { diagnosticEvent } from '../diagnostics/logger';

vi.mock('../diagnostics/logger', () => ({ diagnosticEvent: vi.fn() }));
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it('waits for a real shortcut and reports its absence', async () => {
  vi.useFakeTimers();
  const type = vi.fn();
  const test = new InputTest(type);
  const task = test.arm(async () => true);
  await vi.advanceTimersByTimeAsync(10000);
  expect(await task).toBe('noShortcut');
  expect(type).not.toHaveBeenCalled();
  expect(test.trigger()).toBe(false);
  expect(diagnosticEvent).toHaveBeenCalledWith('input.test.noShortcut');
});

it.each([true, false])('checks actual delivery after helper success, received=%s', async received => {
  vi.useFakeTimers();
  const type = vi.fn(async () => {});
  const test = new InputTest(type);
  const task = test.arm(async check => !check || received);
  test.trigger();
  test.trigger();
  await vi.advanceTimersByTimeAsync(600);
  expect(await task).toBe(received ? 'received' : 'missing');
  expect(type).toHaveBeenCalledExactlyOnceWith('峡谷雷达123', expect.anything(), expect.any(Function), undefined, 'self');
});

it('rejects lost focus and stops a running helper on cancellation', async () => {
  const type = vi.fn(async (_: string, signal: AbortSignal) => new Promise<void>(done => {
    signal.addEventListener('abort', () => done());
  }));
  const test = new InputTest(type);
  const first = test.arm(async () => false);
  test.trigger();
  expect(await first).toBe('cancelled');
  expect(type).not.toHaveBeenCalled();
  const next = test.arm(async () => true);
  test.trigger();
  await vi.waitFor(() => expect(type).toHaveBeenCalledOnce());
  test.cancel();
  expect(await next).toBe('cancelled');
  expect(type.mock.calls[0][1].aborted).toBe(true);
});
