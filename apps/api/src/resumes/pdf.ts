import { getDocumentProxy } from 'unpdf';

/** A PDF's text items with the names of their fonts: what the emphasis read and the check of a print both need (backlog 246). */

/** `y`: the item's baseline, up from the foot of its page. */
export type PdfItem = { str: string; font: string; hasEOL: boolean; y: number };

/** One list of items per page. */
export async function readPdf(pdf: Buffer): Promise<PdfItem[][]> {
  // A copy, as pdfjs may take over the bytes it is given and the check's are stored.
  const doc = await getDocumentProxy(new Uint8Array(pdf), { fontExtraProperties: true });
  try {
    const pages: PdfItem[][] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const { items } = await page.getTextContent();
      // Loads the fonts, so their names can be read.
      await page.getOperatorList();
      pages.push(items.flatMap((item) => ('str' in item
        ? [{ str: item.str, font: (page.commonObjs.get(item.fontName) as { name: string }).name, hasEOL: item.hasEOL, y: item.transform[5] as number }]
        : [])));
    }
    return pages;
  } finally {
    await doc.loadingTask.destroy();
  }
}
