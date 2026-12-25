import { _electron as electron, expect, test } from '@playwright/test';
import { join } from 'node:path';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';

test('input experiment defaults off and fixture cannot register a real shortcut', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'radar-input-'));
  const app = await electron.launch({ args: [join(process.cwd(), 'out/main/index.js'), '--fixture-live-match', `--user-data-dir=${dir}`], env: { ...process.env, PLAYWRIGHT_TEST: '1' } });
  try {
    const page = await app.firstWindow();
    await page.getByRole('tab', { name: '设置', exact: true }).click();
    const input = page.getByRole('switch', { name: /游戏内填入战绩/ });
    await expect(input).not.toBeChecked();
    await input.click();
    await expect(page.getByText('无法开启：仅支持 Windows，请检查快捷键是否被占用。')).toBeVisible();
    await expect(input).not.toBeChecked();
    await expect(page.getByRole('switch', { name: /自动复制战绩/ })).not.toBeChecked();
    const output = join(dir, 'input.txt');
    await app.evaluate(({ dialog, ipcMain }, path) => {
      dialog.showSaveDialog = (async () => ({ canceled: false, filePath: path })) as typeof dialog.showSaveDialog;
      ipcMain.removeHandler('settings:get');
      ipcMain.handle('settings:get', () => ({
        autoOpenLiveMatch: false, autoAcceptReadyCheck: false, showLaneDifferences: true, gameTextInput: true
      }));
    }, output);
    await page.getByRole('button', { name: '导出日志' }).click();
    await expect(page.getByText(/诊断日志已保存/)).toBeVisible();
    expect(await readFile(output, 'utf8')).toContain('input.unsupported');
    await page.reload();
    await page.getByRole('tab', { name: '设置', exact: true }).click();
    await page.getByRole('button', { name: '开始测试' }).click();
    await expect(page.getByRole('textbox', { name: '测试输入框' })).toHaveValue('');
    await expect(page.getByText(/填入失败，请导出日志/)).toBeVisible();
    await page.screenshot({ path: '/private/tmp/radar-game-input-settings.png' });
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});
