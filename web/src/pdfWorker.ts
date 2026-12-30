// pdf.js's worker as a file of Ledung's own (issue #913), so it is loaded from this page's address and runs under its
// content security policy. Here a PDF is parsed, apart from the page.
import 'pdfjs-dist/legacy/build/pdf.worker.min.mjs';
