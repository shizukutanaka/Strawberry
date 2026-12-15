const {
  _buildGpuInfo,
  _resolveGpuNumberEnv,
} = require('../../gpu_lending_setup_auto_register');

function buildGpuInfo(env = {}) {
  return _buildGpuInfo(
    { vendor: 'NVIDIA', model: 'RTX 3090', apiType: 'CUDA', driverVersion: '550.0' },
    'Linux',
    'x64',
    env,
  );
}

describe('gpu_lending_setup_auto_register env 数値ガード', () => {
  let warnSpy;

  beforeEach(() => {
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('未設定・空文字は既定値を使い警告しない', () => {
    expect(buildGpuInfo()).toMatchObject({
      memoryGB: 8,
      clockMHz: 1500,
      powerWatt: 120,
      pricePerHour: 0.10,
    });
    expect(buildGpuInfo({
      GPU_MEMORY_GB: '',
      GPU_CLOCK_MHZ: '',
      GPU_POWER_WATT: '',
      GPU_PRICE_PER_HOUR: '',
    })).toMatchObject({
      memoryGB: 8,
      clockMHz: 1500,
      powerWatt: 120,
      pricePerHour: 0.10,
    });
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('API スキーマ範囲内の有限数はそのまま使う', () => {
    expect(buildGpuInfo({
      GPU_MEMORY_GB: '24.5',
      GPU_CLOCK_MHZ: '1700',
      GPU_POWER_WATT: '350',
      GPU_PRICE_PER_HOUR: '0.00001',
    })).toMatchObject({
      memoryGB: 24.5,
      clockMHz: 1700,
      powerWatt: 350,
      pricePerHour: 0.00001,
    });
    expect(buildGpuInfo({
      GPU_MEMORY_GB: '8192',
      GPU_CLOCK_MHZ: '20000',
      GPU_POWER_WATT: '20000',
      GPU_PRICE_PER_HOUR: '1000000',
    })).toMatchObject({
      memoryGB: 8192,
      clockMHz: 20000,
      powerWatt: 20000,
      pricePerHour: 1000000,
    });
  });

  it.each([
    ['GPU_MEMORY_GB', 'memoryGB', 8],
    ['GPU_CLOCK_MHZ', 'clockMHz', 1500],
    ['GPU_POWER_WATT', 'powerWatt', 120],
    ['GPU_PRICE_PER_HOUR', 'pricePerHour', 0.10],
  ])('%s の不正値は警告して既定値へフォールバックする', (envName, field, def) => {
    for (const raw of ['abc', 'NaN', 'Infinity', '-Infinity', '-1', '999999999']) {
      warnSpy.mockClear();
      const info = buildGpuInfo({ [envName]: raw });
      expect(info[field]).toBe(def);
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toContain(envName);
      expect(warnSpy.mock.calls[0][0]).toContain(raw);
    }
  });

  it('下限未満・上限超過も既定値へフォールバックする', () => {
    expect(_resolveGpuNumberEnv('GPU_MEMORY_GB', { GPU_MEMORY_GB: '0.5' })).toBe(8);
    expect(_resolveGpuNumberEnv('GPU_MEMORY_GB', { GPU_MEMORY_GB: '8193' })).toBe(8);
    expect(_resolveGpuNumberEnv('GPU_CLOCK_MHZ', { GPU_CLOCK_MHZ: '99' })).toBe(1500);
    expect(_resolveGpuNumberEnv('GPU_CLOCK_MHZ', { GPU_CLOCK_MHZ: '20001' })).toBe(1500);
    expect(_resolveGpuNumberEnv('GPU_POWER_WATT', { GPU_POWER_WATT: '0.5' })).toBe(120);
    expect(_resolveGpuNumberEnv('GPU_POWER_WATT', { GPU_POWER_WATT: '20001' })).toBe(120);
    expect(_resolveGpuNumberEnv('GPU_PRICE_PER_HOUR', { GPU_PRICE_PER_HOUR: '0.000001' })).toBe(0.10);
    expect(_resolveGpuNumberEnv('GPU_PRICE_PER_HOUR', { GPU_PRICE_PER_HOUR: '1000001' })).toBe(0.10);
  });
});
