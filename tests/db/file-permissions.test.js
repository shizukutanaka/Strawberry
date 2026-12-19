const fs = require('fs');
const os = require('os');
const path = require('path');

const { copyPersistedFileSync } = require('../../src/db/json/file-permissions');

describe('copyPersistedFileSync', () => {
  let dir;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strawberry-copy-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('copies a valid file over the destination in the normal path', () => {
    const src = path.join(dir, 'source.json');
    const dest = path.join(dir, 'dest.json');
    fs.writeFileSync(src, JSON.stringify([{ id: 'copied' }]));
    fs.writeFileSync(dest, 'old-destination');

    copyPersistedFileSync(src, dest);

    expect(JSON.parse(fs.readFileSync(dest, 'utf-8'))).toEqual([{ id: 'copied' }]);
  });

  it('leaves the destination unchanged when the copy fails after a partial write', () => {
    const src = path.join(dir, 'source.json');
    const dest = path.join(dir, 'dest.json');
    fs.writeFileSync(src, JSON.stringify([{ id: 'complete' }]));
    fs.writeFileSync(dest, 'original-must-survive');

    const copySpy = jest.spyOn(fs, 'copyFileSync').mockImplementation((_src, copyDest) => {
      fs.writeFileSync(copyDest, 'partial-copy');
      throw new Error('simulated copy failure');
    });
    try {
      expect(() => copyPersistedFileSync(src, dest)).toThrow('simulated copy failure');
    } finally {
      copySpy.mockRestore();
    }

    expect(fs.readFileSync(dest, 'utf-8')).toBe('original-must-survive');
    expect(fs.readdirSync(dir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});
