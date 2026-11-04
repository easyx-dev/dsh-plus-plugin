/**
 * The `dshMarkdownExt` namespace dictionaries.
 *
 * The namespace merge lives beside its key set, so any module naming
 * `TranslateNS<'dshMarkdownExt'>` needs only this file, whichever entry a program
 * loads first.
 *
 * The copy covers the card chrome only: the plugin owns no vocabulary the
 * platform already has, so the code block's own labels stay untouched.
 */
import type {} from '@deepseek-ai/dsh-client-ui-slots'

/** Key-set source of truth: the Chinese dictionary's keys. */
export type MarkdownExtKey = keyof typeof zh

declare module '@deepseek-ai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Diagram card chrome: views, status lines, failures, and the viewer. */
    dshMarkdownExt: MarkdownExtKey
  }
}

/** The copy namespace registered with the client locale service. */
export const MARKDOWN_NS = 'dshMarkdownExt'

/** Chinese copy. */
export const zh = {
  'card.badge': 'mermaid',
  'card.viewDiagram': '图表',
  'card.viewCode': '代码',
  'card.viewOptions': 'Mermaid 视图选项',
  'card.rendering': '正在渲染图表…',
  'card.loading': '正在加载图表运行时…',
  'card.renderFailed': '图表渲染失败：{detail}',
  'card.tooLong': '源码过长（当前 {actual} 字符，上限 {limit}）',
  'card.tooManyLines': '源码行数过多（当前 {actual} 行，上限 {limit}）',
  'card.rendered': '图表已渲染',
  'card.diagramTitle': '{type} 图表',
  'card.genericType': 'mermaid',
  'card.fullscreen': '全屏',
  'card.download': '下载 SVG',
  'card.downloaded': 'SVG 已下载',
  'viewer.close': '关闭',
  'viewer.zoomIn': '放大',
  'viewer.zoomOut': '缩小',
  'viewer.reset': '重置为原始大小',
  'viewer.fit': '适应窗口',
  'code.genericLabel': '代码',
}

/** English copy; typed against the Chinese key set so a missing key fails the build. */
export const en: Record<MarkdownExtKey, string> = {
  'card.badge': 'mermaid',
  'card.viewDiagram': 'Diagram',
  'card.viewCode': 'Code',
  'card.viewOptions': 'Mermaid view options',
  'card.rendering': 'Rendering diagram…',
  'card.loading': 'Loading diagram runtime…',
  'card.renderFailed': 'Diagram failed to render: {detail}',
  'card.tooLong': 'Source is too long ({actual} characters, limit {limit})',
  'card.tooManyLines': 'Source has too many lines ({actual} lines, limit {limit})',
  'card.rendered': 'Diagram rendered',
  'card.diagramTitle': '{type} diagram',
  'card.genericType': 'mermaid',
  'card.fullscreen': 'Fullscreen',
  'card.download': 'Download SVG',
  'card.downloaded': 'SVG downloaded',
  'viewer.close': 'Close',
  'viewer.zoomIn': 'Zoom in',
  'viewer.zoomOut': 'Zoom out',
  'viewer.reset': 'Reset to 100%',
  'viewer.fit': 'Fit to window',
  'code.genericLabel': 'Code',
}