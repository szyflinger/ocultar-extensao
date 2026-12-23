const { Plugin, PluginSettingTab, Setting, editorLivePreviewField } = require("obsidian");
const { Decoration, ViewPlugin } = require("@codemirror/view");
const { syntaxTree } = require("@codemirror/language");

const DEFAULTS = {
  extensions:
    "pdf, jpg, jpeg, png, gif, webp, svg, bmp, heic, avif, tif, tiff, " +
    "mp3, m4a, wav, ogg, flac, mp4, mov, mkv, webm, " +
    "doc, docx, xls, xlsx, csv, ppt, pptx, txt, rtf, epub, zip, eml, " +
    "md, canvas, base",
  readingView: false,
};

const WIKI = /(!?)\[\[([^\[\]\n]+)\]\]/g;
const MARKDOWN = /(!?)\[([^\[\]\n]+)\]\((?:<[^>\n]*>|[^()<\n]|\([^()\n]*\))*\)/g;
const URL_TEXT = /^\s*(?:[a-z][a-z0-9+.-]*:\/\/|www\.)/i;

// Só extensões da lista: assim "Versão 2.0" ou "Reunião 12.05" ficam intactas.
function buildMatcher(list) {
  const items = list
    .split(/[\s,;]+/)
    .map((e) => e.replace(/^\.+/, "").replace(/[^\p{L}\p{N}.]/gu, "").replace(/\./g, "\\."))
    .filter(Boolean);
  // aceita formatação depois da extensão, como em [**nome.pdf**](...)
  return items.length ? new RegExp(`\\.(?:${items.join("|")})(?=[*_~=\\s]*$)`, "iu") : null;
}

// Posição da extensão em um texto: {start, end} ou null.
function findExtension(text, matcher) {
  if (!matcher || URL_TEXT.test(text)) return null;
  const m = matcher.exec(text);
  if (!m || !/[^\s*_~=/]/.test(text.slice(0, m.index).split("/").pop())) return null;
  return { start: m.index, end: m.index + m[0].length };
}

// Links de uma linha: limites do link e da extensão a ocultar.
function findLinks(line, matcher) {
  const found = [];
  const add = (m, textStart, text) => {
    if (m[1]) return; // incorporação (![[...]])
    const ext = findExtension(text, matcher);
    if (!ext) return;
    found.push({
      from: m.index,
      to: m.index + m[0].length,
      start: textStart + ext.start,
      end: textStart + ext.end,
    });
  };
  for (const m of line.matchAll(WIKI)) {
    const inner = m.index + m[1].length + 2;
    const pipe = m[2].indexOf("|");
    if (pipe >= 0) add(m, inner + pipe + 1, m[2].slice(pipe + 1));
    else add(m, inner, m[2].split("#")[0]); // [[a.pdf#page=3]]
  }
  for (const m of line.matchAll(MARKDOWN)) add(m, m.index + m[1].length + 1, m[2]);
  return found.sort((a, b) => a.start - b.start);
}

function buildDecorations(view, matcher) {
  const { state } = view;
  if (!matcher || !state.field(editorLivePreviewField, false)) return Decoration.none;
  const tree = syntaxTree(state);
  const ranges = [];
  let last = -1;
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = state.doc.lineAt(pos);
      pos = line.to + 1;
      if (line.number <= last) continue;
      last = line.number;
      if (!line.text.includes("](") && !line.text.includes("[[")) continue;
      for (const link of findLinks(line.text, matcher)) {
        const a = line.from + link.from;
        const b = line.from + link.to;
        // cursor no link: mostra o texto completo, para poder editar
        if (state.selection.ranges.some((r) => r.from <= b && r.to >= a)) continue;
        const node = tree.resolveInner(line.from + link.start, 1);
        if (/code|math|comment|frontmatter/i.test(node.name)) continue;
        ranges.push(Decoration.replace({}).range(line.from + link.start, line.from + link.end));
      }
    }
  }
  return Decoration.set(ranges, true);
}

function livePreviewExtension(matcher) {
  return ViewPlugin.fromClass(
    class {
      constructor(view) {
        this.decorations = buildDecorations(view, matcher);
      }
      update(u) {
        if (
          u.docChanged ||
          u.viewportChanged ||
          u.selectionSet ||
          syntaxTree(u.startState) !== syntaxTree(u.state) ||
          u.startState.field(editorLivePreviewField, false) !==
            u.state.field(editorLivePreviewField, false)
        ) {
          this.decorations = buildDecorations(u.view, matcher);
        }
      }
    },
    { decorations: (v) => v.decorations }
  );
}

// Conteúdo já renderizado: envolve a extensão em um <span>; o CSS decide onde ocultar.
function markRenderedLinks(el, matcher) {
  if (!matcher) return;
  for (const a of el.querySelectorAll("a.internal-link, a.external-link")) {
    if (a.querySelector(".ocultar-extensao") || URL_TEXT.test(a.textContent)) continue;
    const walker = a.ownerDocument.createTreeWalker(a, 4 /* NodeFilter.SHOW_TEXT */);
    let node = null;
    while (walker.nextNode()) if (walker.currentNode.data.trim()) node = walker.currentNode;
    if (!node) continue;
    let text = node.data;
    // [[a.pdf#page=3]] aparece como "a.pdf > page=3"
    if ((a.getAttribute("data-href") || "").includes("#")) text = text.split(/ > |#/)[0];
    const ext = findExtension(text, matcher);
    if (!ext) continue;
    const target = node.splitText(ext.start);
    target.splitText(ext.end - ext.start);
    const span = a.ownerDocument.createElement("span");
    span.className = "ocultar-extensao";
    target.replaceWith(span);
    span.appendChild(target);
  }
}

module.exports = class HideExtensionPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULTS, await this.loadData());
    this.editorExtension = [];
    this.apply();
    this.registerEditorExtension(this.editorExtension);
    this.registerMarkdownPostProcessor((el) => markRenderedLinks(el, this.matcher), 1000);
    this.addSettingTab(new HideExtensionSettings(this.app, this));
  }

  onunload() {
    document.body.classList.remove("ocultar-extensao-leitura");
  }

  apply() {
    this.matcher = buildMatcher(this.settings.extensions);
    this.editorExtension.length = 0;
    this.editorExtension.push(livePreviewExtension(this.matcher));
    document.body.classList.toggle("ocultar-extensao-leitura", this.settings.readingView);
  }

  async save() {
    await this.saveData(this.settings);
    this.apply();
    this.app.workspace.updateOptions();
  }
};

class HideExtensionSettings extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    this.containerEl.empty();
    new Setting(this.containerEl)
      .setName("Extensões a ocultar")
      .setDesc("Separadas por vírgula. Em callouts e tabelas, reabra a nota para atualizar.")
      .addTextArea((area) => {
        area.setValue(this.plugin.settings.extensions).onChange(async (value) => {
          this.plugin.settings.extensions = value;
          await this.plugin.save();
        });
        area.inputEl.rows = 6;
      });
    new Setting(this.containerEl)
      .setName("Também no modo leitura")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.settings.readingView).onChange(async (value) => {
          this.plugin.settings.readingView = value;
          await this.plugin.save();
        })
      );
  }
}
