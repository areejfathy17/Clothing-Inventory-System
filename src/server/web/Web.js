/**
 * Web app entry point: serves the single-page application.
 * All data access goes through api() (see api/Api.js).
 */
function doGet() {
  return HtmlService.createTemplateFromFile('ui/Index')
    .evaluate()
    .setTitle('نظام إدارة مخزون الكسوة')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** Inline a UI file into the page template (server-side only; ends with "_" so it is not callable from the browser). */
function include_(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}
