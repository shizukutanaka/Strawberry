const fs = require('fs');
const path = require('path');
const { logger } = require('./logger');

let quarantineSequence = 0;

function quarantineCorruptFile(filePath, label, parseError) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const quarantinedTo = `${filePath}.corrupt-${stamp}-${process.pid}-${String(quarantineSequence++).padStart(6, '0')}`;
  const fileName = path.basename(filePath);
  try {
    fs.renameSync(filePath, quarantinedTo);
    logger.error(`[${label}] corrupt ${fileName} quarantined`, {
      error: parseError.message,
      quarantinedTo,
    });
  } catch (e) {
    logger.error(`[${label}] corrupt ${fileName} could not be quarantined`, {
      error: parseError.message,
      quarantineError: e.message,
    });
  }
}

module.exports = { quarantineCorruptFile };
