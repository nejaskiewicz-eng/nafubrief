import type { Content } from 'pdfmake/interfaces'
export async function offerPdf(title: string, body: string) {
  const [{ default: pdf }, { default: fonts }] = await Promise.all([
    import('pdfmake/build/pdfmake'),
    import('pdfmake/build/vfs_fonts'),
  ])
  const content: Content[] = []
  for (const line of body
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean)) {
    const major = line.startsWith('## '),
      minor = line.startsWith('### ')
    content.push({
      text: line.replace(/^###? /, '').replaceAll('**', ''),
      bold: major || minor,
      fontSize: major ? 25 : minor ? 13 : 10.5,
      color: minor ? '#00758a' : '#122536',
      margin: [0, minor ? 10 : 0, 0, major ? 16 : 6],
      pageBreak: major && content.length ? 'before' : undefined,
    })
  }
  pdf
    .createPdf(
      {
        content,
        pageMargins: [46, 64, 46, 54],
        defaultStyle: { lineHeight: 1.2 },
        header: { text: 'NAFU DESIGN     /     ' + title, margin: [46, 26], fontSize: 10, color: '#00758a' },
        footer: (n, total) => ({ text: n + ' / ' + total, alignment: 'right', margin: [46, 14], fontSize: 9 }),
      },
      undefined,
      undefined,
      fonts as unknown as Record<string, string>,
    )
    .download(title.replace(/[^\p{L}\d]+/gu, '-') + '.pdf')
}
