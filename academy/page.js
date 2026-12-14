'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

// Keep the edition, artwork and all exercises intact, with a single sandboxed srcdoc.
// Only static bytes are shared. The host inserts the student's state after authorization.
async function build(file = path.join(__dirname, 'content.html')) {
  const [html, css, math, dashboard] = await Promise.all([
    file, ...['dashboard.css', 'calculations.js', 'dashboard.js'].map(f => path.join(__dirname, f))
  ].map(f => fs.readFile(f)));
  const head = html.indexOf('</head>');
  const start = html.lastIndexOf('});render();\n') + 3;
  const end = html.lastIndexOf('</body>');
  if (head < 0 || start <= head || end <= start || !html.includes('<!--NY_ACADEMY_BOOT-->')) {
    throw Error('Incompatible academy edition');
  }
  return Buffer.concat([
    html.subarray(0, head), Buffer.from('<style>'), css, Buffer.from('</style>'),
    html.subarray(head, start), html.subarray(start + 'render();'.length, end),
    Buffer.from('<script>\n'), math, dashboard, Buffer.from('\nrender();\n</script>'), html.subarray(end)
  ]);
}
function reader(file) {
  let cached;
  return () => cached ||= build(file).catch(error => { cached = null; throw error; });
}
module.exports = { build, reader };
if (require.main === module) build().then(bytes => process.stdout.write(bytes));
