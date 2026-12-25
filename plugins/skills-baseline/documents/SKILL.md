---
name: documents
description: Read PDF, Word, Excel and PowerPoint files, scans included, and make a PDF, an image or a chart.
---

Run each script with `exec_command`: put the `cmd` line in `cmd` and the lines under `stdin:` in `stdin`. `uv` downloads a package the first time and reuses its cache after that.

## Reading

An attachment line gives an `<id>`. Its read-only file is `$ATTACHMENTS/<id>`. Its original name and MIME type are on the same line.

Read a PDF's text:

    cmd: uv run --with pymupdf python - "$ATTACHMENTS/<id>"
    stdin:
    import sys
    import pymupdf

    for page in pymupdf.open(sys.argv[1]):
        print(page.get_text())

A scanned page has no text layer and prints nothing. Render the pages you need as images, then call `view_image` on each and read them:

    cmd: uv run --with pymupdf python - "$ATTACHMENTS/<id>" pages 1 2
    stdin:
    import sys
    from pathlib import Path

    import pymupdf

    path, folder, *numbers = sys.argv[1:]
    Path(folder).mkdir(exist_ok=True)
    document = pymupdf.open(path)
    for number in map(int, numbers):
        out = f'{folder}/{number}.png'
        document[number - 1].get_pixmap(dpi=150).save(out)
        print(out)

Pages are numbered from 1. Render only the pages the question needs; each one costs as much as a photo.

Read a docx, including its tables:

    cmd: uv run --with python-docx python - "$ATTACHMENTS/<id>"
    stdin:
    import sys
    from docx import Document

    document = Document(sys.argv[1])
    for paragraph in document.paragraphs:
        print(paragraph.text)
    for table in document.tables:
        for row in table.rows:
            print('\t'.join(cell.text for cell in row.cells))

Read an xlsx, one sheet at a time:

    cmd: uv run --with openpyxl python - "$ATTACHMENTS/<id>"
    stdin:
    import sys
    from openpyxl import load_workbook

    workbook = load_workbook(sys.argv[1], data_only=True)
    for sheet in workbook.worksheets:
        print(f'# {sheet.title}')
        for row in sheet.iter_rows(values_only=True):
            print('\t'.join('' if value is None else str(value) for value in row))

Read a pptx:

    cmd: uv run --with python-pptx python - "$ATTACHMENTS/<id>"
    stdin:
    import sys
    from pptx import Presentation

    for slide in Presentation(sys.argv[1]).slides:
        for shape in slide.shapes:
            if shape.has_text_frame:
                print(shape.text_frame.text)

A photo already reaches you as an image, so look at it. For any file that is not an attachment, pass its path instead of `$ATTACHMENTS/<id>`.

Old `.doc` and `.xls` files are not read. Ask the owner for a `.docx` or `.xlsx`.

## Making

Write the file in your workspace, then call `view_image` with its path. The tool result gives the `<id>` to pass to `send`.

Make a PDF from paragraphs:

    cmd: uv run --with reportlab python - report.pdf
    stdin:
    import sys
    from xml.sax.saxutils import escape

    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import getSampleStyleSheet
    from reportlab.lib.units import mm
    from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer

    text = "First paragraph.\n\nSecond paragraph."
    story = []
    style = getSampleStyleSheet()['BodyText']
    for block in text.split('\n\n'):
        story.append(Paragraph(escape(block).replace('\n', '<br/>'), style))
        story.append(Spacer(1, 2 * mm))
    SimpleDocTemplate(sys.argv[1], pagesize=A4).build(story)

The string is the document, so put a blank line between paragraphs. For long text or text with quotes, write it to a file first and read it in the script.

Make an image with Pillow:

    cmd: uv run --with Pillow python - picture.png
    stdin:
    import sys
    from PIL import Image, ImageDraw

    image = Image.new('RGB', (800, 600), 'white')
    draw = ImageDraw.Draw(image)
    draw.text((40, 40), 'Hello', fill='black')
    image.save(sys.argv[1])

Make a chart with matplotlib:

    cmd: uv run --with matplotlib python - chart.png
    stdin:
    import sys
    import matplotlib.pyplot as plt

    plt.plot([1, 4, 9], marker='o')
    plt.savefig(sys.argv[1])

After each one, call `view_image` with the file's path. Its result gives the `<id>` to pass to `send` as `attachment:<id>` in a bubble of its own; use ordinary text in the other bubbles.
