export type HtmlOp =
  | { type: 'open'; tagName: string; ns?: string; attrs?: Record<string, string>; style?: Record<string, string>; classes?: string[] }
  | { type: 'close'; tagName: string }
  | { type: 'text'; content: string };
