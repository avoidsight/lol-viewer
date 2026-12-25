import { TEST_TEXT, type InputTestResult } from '../../shared/input-test';
import { diagnosticEvent } from '../diagnostics/logger';
import { typeWithWindowsHelper } from './windows-helper';

type Probe = (checkValue: boolean) => Promise<boolean>;

export class InputTest {
  private pending?: { start: () => void; cancel: () => void };

  constructor(private readonly type = typeWithWindowsHelper) {}

  cancel() { this.pending?.cancel(); }

  trigger(): boolean {
    if (!this.pending) return false;
    this.pending.start();
    return true;
  }

  arm(probe: Probe): Promise<InputTestResult> {
    this.cancel();
    diagnosticEvent('input.test.armed');
    return new Promise(resolve => {
      const abort = new AbortController();
      const finish = (result: InputTestResult) => {
        if (abort.signal.aborted) return;
        clearTimeout(timer);
        this.pending = undefined;
        abort.abort();
        if (result !== 'failed') diagnosticEvent(`input.test.${result}`);
        resolve(result);
      };
      const timer = setTimeout(() => finish('noShortcut'), 10_000);
      const run = async () => {
        const focused = () => probe(false);
        if (!await focused()) return finish('cancelled');
        await this.type(TEST_TEXT, abort.signal, focused, undefined, 'self');
        // Windows 接收按键后，渲染进程还需要时间处理输入事件。
        for (let i = 0; i < 10 && !abort.signal.aborted; i++) {
          if (await probe(true)) return finish('received');
          await new Promise(done => setTimeout(done, 50));
        }
        finish('missing');
      };
      let started = false;
      this.pending = {
        cancel: () => finish('cancelled'),
        start: () => {
          if (started) return;
          started = true;
          clearTimeout(timer);
          void run().catch(() => finish('failed'));
        }
      };
    });
  }
}
