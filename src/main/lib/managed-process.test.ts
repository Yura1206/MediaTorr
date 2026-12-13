import { describe, expect, it, vi } from 'vitest';
import { stopManagedProcess } from './managed-process';

describe('управление запущенными приложением процессами', () => {
  it('завершает принадлежащий приложению живой процесс', () => {
    const kill = vi.fn(() => true);
    expect(stopManagedProcess({ kill, killed: false, exitCode: null })).toBe(true);
    expect(kill).toHaveBeenCalledOnce();
  });

  it('не затрагивает отсутствующий, уже завершённый или уже остановленный процесс', () => {
    const kill = vi.fn(() => true);
    expect(stopManagedProcess(null)).toBe(false);
    expect(stopManagedProcess({ kill, killed: false, exitCode: 0 })).toBe(false);
    expect(stopManagedProcess({ kill, killed: true, exitCode: null })).toBe(false);
    expect(kill).not.toHaveBeenCalled();
  });

  it('безопасно сообщает о неудачной отправке сигнала', () => {
    const kill = vi.fn(() => { throw new Error('process already exited'); });
    expect(stopManagedProcess({ kill, killed: false, exitCode: null })).toBe(false);
  });
});
