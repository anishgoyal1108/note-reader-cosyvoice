'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { makePublicPdf } = require('./public-pdf-samples.cjs');

// Use an empty test vault. Never read an existing file or install a plugin.
async function createLab(destination) {
  if (!destination) throw new Error('Specify a new directory for the public samples.');
  fs.mkdirSync(destination);
  const write = (name, value) => fs.writeFileSync(path.join(destination, name), value, { flag: 'wx' });
  const scene = [
    'The path turns toward a quiet square where visitors can sit and listen to the water.',
    'A painted sign gives clear directions to the workshop and the old station.',
    'Morning light falls across the stone steps and the open doors of the museum.',
    'Two friends compare the colors in their sketchbooks before they continue along the river.',
    'A small brass bell marks the start of the next tour, and the guide unfolds a map.',
    'The group pauses at the bridge to look back at the gardens and the market.',
  ];
  const chapters = Array.from({ length: 12 }, (_, i) => {
    const paragraphs = Array.from({ length: 15 }, (_, j) => {
      const offset = (j + i) % scene.length;
      return 'At stop ' + (j + 1) + ', we take another look. ' + scene.slice(offset).concat(scene.slice(0, offset)).join(' ');
    });
    return '## Walk ' + (i + 1) + '\n\n' + paragraphs.join('\n\n');
  });
  write('City walks.md', '# A city on foot\n\n' + chapters.join('\n\n'));
  write('The reading room.md', '# The reading room\n\nA quiet room opens onto the garden. There is a map on the long table.\n\nVisitors leave short notes about the places they have explored. Tomorrow a new walking tour will begin here.\n');
  for (const kind of ['columns', 'math', 'headings', 'scan']) write(kind + '.pdf', await makePublicPdf(kind));
}

if (require.main === module) createLab(process.argv[2]).catch(error => { console.error(error.message); process.exitCode = 1; });
