export const HIGHLIGHT_FALLBACK_CSS = `
:root,
html[data-cr-theme="amber"] {
  --cr-sentence-bg: rgba(255, 213, 79, 0.35);
  --cr-word-bg: rgba(255, 160, 0, 0.58);
  --cr-word-color: inherit;
}

html[data-cr-theme="sky"] {
  --cr-sentence-bg: rgba(56, 189, 248, 0.25);
  --cr-word-bg: rgba(14, 165, 233, 0.48);
  --cr-word-color: inherit;
}

html[data-cr-theme="mint"] {
  --cr-sentence-bg: rgba(52, 211, 153, 0.26);
  --cr-word-bg: rgba(16, 185, 129, 0.48);
  --cr-word-color: inherit;
}

html[data-cr-theme="lavender"] {
  --cr-sentence-bg: rgba(167, 139, 250, 0.28);
  --cr-word-bg: rgba(139, 92, 246, 0.48);
  --cr-word-color: inherit;
}

html[data-cr-theme="rose"] {
  --cr-sentence-bg: rgba(251, 113, 133, 0.26);
  --cr-word-bg: rgba(244, 63, 94, 0.48);
  --cr-word-color: inherit;
}

html[data-cr-dark="1"],
html[data-cr-dark="1"][data-cr-theme="amber"] {
  --cr-sentence-bg: rgba(217, 119, 6, 0.34);
  --cr-word-bg: rgba(146, 64, 14, 0.92);
  --cr-word-color: #fef3c7;
}

html[data-cr-dark="1"][data-cr-theme="sky"] {
  --cr-sentence-bg: rgba(2, 132, 199, 0.34);
  --cr-word-bg: rgba(3, 105, 161, 0.92);
  --cr-word-color: #ffffff;
}

html[data-cr-dark="1"][data-cr-theme="mint"] {
  --cr-sentence-bg: rgba(5, 150, 105, 0.34);
  --cr-word-bg: rgba(4, 120, 87, 0.92);
  --cr-word-color: #ffffff;
}

html[data-cr-dark="1"][data-cr-theme="lavender"] {
  --cr-sentence-bg: rgba(124, 58, 237, 0.34);
  --cr-word-bg: rgba(109, 40, 217, 0.92);
  --cr-word-color: #ffffff;
}

html[data-cr-dark="1"][data-cr-theme="rose"] {
  --cr-sentence-bg: rgba(225, 29, 72, 0.34);
  --cr-word-bg: rgba(190, 18, 60, 0.92);
  --cr-word-color: #ffffff;
}

::highlight(chrome-reader-sentence) {
  background-color: var(--cr-sentence-bg);
}

::highlight(chrome-reader-word) {
  background-color: var(--cr-word-bg);
  color: var(--cr-word-color);
}

.cm-content .cr-cm-sentence {
  background-color: var(--cr-sentence-bg) !important;
  border-radius: 3px;
}

.cm-content .cr-cm-word,
.cm-content .cr-cm-sentence.cr-cm-word,
.cm-content .cr-cm-word .cr-cm-sentence,
.cm-content .cr-cm-sentence .cr-cm-word {
  background-color: var(--cr-word-bg) !important;
  color: var(--cr-word-color) !important;
  border-radius: 3px;
}
`;
