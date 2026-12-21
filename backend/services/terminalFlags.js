// JAVITH 19-12-2026,SuMu: Preserve SQL bit and legacy text flags from frmSignOn.vb.
function terminalFlag(value) {
  return /^(1|true|y)$/i.test(String(value ?? '').trim());
}

module.exports = { terminalFlag };
