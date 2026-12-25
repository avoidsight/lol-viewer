import type { AppSettings } from '../../../../shared/ipc';
import { useEffect, useRef, useState } from 'react';
import './settings.css';

const testMessages = {
  received: '测试通过，已收到完整文字。',
  missing: '未收到完整文字，请导出日志排查。',
  noShortcut: '未检测到快捷键，请检查按键是否被占用。',
  cancelled: '测试已取消。',
  failed: '填入失败，请导出日志排查。'
};

function InputTestRow() {
  const field = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState('无需进入游戏。');
  const [running, setRunning] = useState(false);
  const cancel = () => { void window.lolViewer?.inputTest?.('cancel').catch(() => {}); };
  useEffect(() => cancel, []);
  async function start() {
    if (!field.current || running) return;
    field.current.value = '';
    field.current.focus();
    setRunning(true);
    setMessage('请在 10 秒内按下 Ctrl + Alt + V 并松开。');
    try {
      const result = await window.lolViewer?.inputTest?.('arm');
      setMessage(testMessages[result ?? 'failed']);
    } catch { setMessage(testMessages.failed); }
    finally { setRunning(false); }
  }
  return <div className="settings-row">
    <span><strong>输入测试</strong><small aria-live="polite">{message}</small></span>
    <div className="settings-input-test">
      <input id="game-input-test" aria-label="测试输入框" ref={field} readOnly={!running}
        onPaste={event => event.preventDefault()} onBlur={() => { if (running) cancel(); }} />
      <button type="button" disabled={running} onClick={() => void start()}>{running ? '测试中…' : '开始测试'}</button>
    </div>
  </div>;
}

function SettingSwitch({
  title,
  description,
  checked,
  onChange
}: {
  title: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return <label className="settings-row"><span><strong>{title}</strong>{description && <small>{description}</small>}</span><span className="settings-switch"><input type="checkbox" role="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} /><span className="settings-switch__track" aria-hidden="true"><i /></span></span></label>;
}

export default function SettingsPage({
  settings,
  message,
  onAutoOpenChange,
  onAutoAcceptChange,
  onAutoCopyEnemyHistoryChange,
  onGameTextInputChange,
  onClearCache
}: {
  settings: AppSettings;
  message: string;
  onAutoOpenChange: (checked: boolean) => void;
  onAutoAcceptChange: (checked: boolean) => void;
  onGameTextInputChange?: (checked: boolean) => void;
  onAutoCopyEnemyHistoryChange?: (checked: boolean) => void;
  onClearCache: () => void;
}) {
  const [version, setVersion] = useState<string>();
  const [exporting, setExporting] = useState(false);
  const [exportMessage, setExportMessage] = useState('');
  async function exportLogs() {
    if (exporting) return;
    setExporting(true); setExportMessage('');
    try {
      const result = await window.lolViewer?.exportDiagnostics?.();
      setExportMessage(result?.status === 'saved' ? '诊断日志已保存，可将文件发给开发者排查。'
        : result?.status === 'cancelled' ? '' : result?.status === 'busy' ? '日志正在导出，请稍候。' : '导出失败，请检查保存位置和磁盘空间后重试。');
    } catch { setExportMessage('导出失败，请稍后重试。'); }
    finally { setExporting(false); }
  }
  useEffect(() => {
    let disposed = false;
    void window.lolViewer?.getAppVersion?.().then(value => { if (!disposed) setVersion(value); }).catch(() => {});
    return () => { disposed = true; };
  }, []);
  return <main className="settings-page"><div className="settings-page__inner">
    <header className="settings-page__heading"><h1>设置</h1></header>
    <section className="settings-page__section" aria-labelledby="match-settings"><h2 id="match-settings">游戏辅助</h2>
      <SettingSwitch title="自动打开对战信息" description="进入选人或游戏时，自动切到对战信息。" checked={settings.autoOpenLiveMatch} onChange={onAutoOpenChange} />
      <SettingSwitch title="自动接受匹配" checked={settings.autoAcceptReadyCheck} onChange={onAutoAcceptChange} />
      <SettingSwitch title="自动复制战绩" description="选人时复制队友战绩，进入游戏后复制敌方战绩。各覆盖剪贴板一次。" checked={settings.autoCopyEnemyHistory === true} onChange={onAutoCopyEnemyHistoryChange ?? (() => {})} />
      <SettingSwitch title="游戏内填入战绩（实验）" description="先在对战页加载战绩，再在游戏内按 Enter 打开聊天框，按 Ctrl + Alt + V 填入后自行发送。仅 Windows；切出游戏可中止。" checked={settings.gameTextInput === true} onChange={onGameTextInputChange ?? (() => {})} />
      {settings.gameTextInput && <InputTestRow />}
    </section>
    <section className="settings-page__section" aria-labelledby="maintenance-settings"><h2 id="maintenance-settings">本地维护</h2><div className="settings-row"><span><strong>清理缓存</strong><small>清除本地战绩缓存，不影响游戏战绩。</small></span><button type="button" onClick={onClearCache}>清理缓存</button></div>
      <div className="settings-row"><span><strong>诊断日志</strong><small>仅本地保存最近 7 天，最多约 3 MB。不含玩家信息或令牌，不自动上传。</small></span><button type="button" disabled={exporting} onClick={() => void exportLogs()}>{exporting ? '正在导出…' : '导出日志'}</button></div>
    </section>
    {exportMessage && <p className="settings-page__message" role="status">{exportMessage}</p>}
    {message && <p className="settings-page__message" aria-live="polite">{message}</p>}
    <footer className="settings-page__version">峡谷雷达 <span>{version ? `v${version}` : '版本信息不可用'}</span></footer>
  </div></main>;
}
