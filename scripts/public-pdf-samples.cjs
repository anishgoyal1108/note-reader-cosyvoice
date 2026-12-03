'use strict';

const { PDFDocument, StandardFonts } = require('pdf-lib');

// Original public fixtures. Keep them generated: no input files or user metadata.
async function makePublicPdf(kind) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const body = await doc.embedFont(StandardFonts.TimesRoman);
  const heading = await doc.embedFont(StandardFonts.TimesRomanBold);
  const italic = await doc.embedFont(StandardFonts.TimesRomanItalic);
  const page = () => doc.addPage([600, 800]);
  const write = (p, text, x, y, font = body, size = 12) => p.drawText(text, { x, y, font, size });
  if (kind === 'columns') {
    for (const marker of ['Garden', 'Market']) {
      const p = page();
      for (let row = 1; row <= 4; row++) {
        // Deliberately interleave drawing order, right before left.
        write(p, marker + ' east walk, stop ' + row + '.', 326, 690 - row * 18);
        write(p, marker + ' west walk, stop ' + row + '.', 45, 690 - row * 18);
      }
    }
  } else if (kind === 'math') {
    const p = page();
    write(p, 'The short label x is kept in the text.', 40, 735);
    write(p, 'The following display defines the map:', 40, 716);
    write(p, 'a = max(u, v - w),', 190, 665, italic);
    write(p, 'b = min(u, v + w).', 190, 642, italic);
    write(p, '(1)', 518, 652);
    write(p, 'The walking tour resumes here.', 40, 580);
  } else if (kind === 'headings') {
    ['1 Walking routes', '2 Visiting hours'].forEach((title, i) => {
      const p = page();
      write(p, title, 45, 714, heading, 19);
      write(p, 'People gather at the station to begin their walk.', 45, 678);
      write(p, (i + 1) + '.1 Meeting points', 45, 610, heading, 15);
      write(p, 'Visitors can find the next sign beside the fountain.', 45, 575);
      write(p, 'The guide brings a map and a small notebook.', 45, 555);
    });
  } else if (kind === 'scan') {
    // One-bit raster of "Museum opens at nine.", with no hidden text layer.
    const image = await doc.embedPng(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAKgAAAAoAQAAAABCgIzBAAAApElEQVR4nGP8z4AFMGETZBgVhQAmhhcOUCYDww+GBijr/3P7/zDwHcZgYmD4kXKiXOVJR79svU5H0hOoCcwNXF8YdvwyeRFoP0WE9RdYlIWBgeHXCRBrwjNhi5bLT5QgahkYhGxArApm2wYGBjmoCf//f/nzAeSAf40MDAz/oKIsTF94FBjYzkj8r69hYGA7AHEZFOyHuw/iMiyAcTQ9gAGt0joAV6BQHt+Cwj0AAAAASUVORK5CYII=', 'base64'));
    page().drawImage(image, { x: 45, y: 645, width: 336, height: 80 });
  } else throw new Error('Unknown public sample');
  return doc.save();
}

module.exports = { makePublicPdf };
