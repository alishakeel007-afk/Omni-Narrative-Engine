// Local configuration only. Never prints tokens, contacts providers or restarts processes.
const fs = require('node:fs');
const path = require('node:path');
const keys = ['STUDIO_VIDEO_BACKEND','STUDIO_LTX_URL','STUDIO_LTX_TOKEN','STUDIO_LTX_DISTILLED_URL','STUDIO_LTX_DISTILLED_TOKEN'];
function keyOf(line) { return line.match(/^\s*(?:export\s+)?([A-Z_]+)\s*=/)?.[1]; }
function replaceConnection(original, lines) {
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  return original.split(/\r?\n/).filter(line => !keys.includes(keyOf(line))).join(newline).replace(/[\r\n]*$/, '') + newline + lines.join(newline) + newline;
}
function connect(directory, endpoint, reviewed, rollback = false) {
  const envPath = path.join(directory,'.env.local');
  const backupPath = path.join(directory,'.env.local.partner-rollback');
  if (!reviewed) throw new Error('Review and archive pending/uncertain partner jobs before changing endpoints; pass --legacy-jobs-reviewed after that review.');
  const original = fs.readFileSync(envPath,'utf8');
  if (!fs.existsSync(backupPath)) throw new Error('The private partner rollback must exist before switching endpoints.');
  const backupLines = fs.readFileSync(backupPath,'utf8').split(/\r?\n/).filter(line => keys.includes(keyOf(line)));
  if (!backupLines.some(line => keyOf(line) === 'STUDIO_LTX_URL') || !backupLines.some(line => keyOf(line) === 'STUDIO_LTX_TOKEN')) throw new Error('The private rollback does not contain both partner connection settings. No change made.');
  let lines = backupLines;
  if (!rollback) {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:' || !url.hostname.endsWith('.modal.run') || url.username || url.password || url.search || url.hash || !['','/'].includes(url.pathname)) throw new Error('Use the root HTTPS URL printed for the deployed api function.');
    const secret = fs.readFileSync(path.join(directory,'.env.modal-distilled.secret'),'utf8');
    const token = secret.match(/^STUDIO_LTX_TOKEN=([A-Za-z0-9+/=]+)\r?$/m)?.[1];
    if (!token || Buffer.from(token,'base64').length < 32) throw new Error('The private API token file is missing a valid 32-byte bearer token.');
    const root = url.origin;
    lines = [`STUDIO_VIDEO_BACKEND="modal-ltx"`,`STUDIO_LTX_URL="${root}"`,`STUDIO_LTX_TOKEN="${token}"`,`STUDIO_LTX_DISTILLED_URL="${root}"`,`STUDIO_LTX_DISTILLED_TOKEN="${token}"`];
  }
  fs.writeFileSync(envPath,replaceConnection(original,lines));
}
module.exports = {connect, replaceConnection};
if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    connect(process.cwd(),args.find(item => !item.startsWith('--')),args.includes('--legacy-jobs-reviewed'),args.includes('--rollback'));
    console.log('Local connection settings updated. Private rollback preserved. No credentials printed; no network request or restart performed.');
  } catch (error) { console.error(error.message); process.exitCode=1; }
}
