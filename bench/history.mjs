// A chat's history from OpenClaw's chat.history, slimmed for recordings: who, when, what was
// said, which tools were called with what, and what came back.
export function slimHistory(messages) {
  return (messages ?? []).map((m) => {
    const parts = Array.isArray(m.content) ? m.content : [{ type: 'text', text: String(m.content ?? '') }];
    const text = parts.filter((p) => p.type === 'text').map((p) => p.text).join('\n').trim();
    const tools = parts.filter((p) => p.type === 'toolCall').map((p) => ({ name: p.name, command: String(p.arguments?.command ?? JSON.stringify(p.arguments ?? {})).slice(0, 600) }));
    const out = { role: m.role, at: m.timestamp ?? m.__openclaw?.recordTimestampMs ?? null };
    if (m.model === 'delivery-mirror') out.notice = true;
    if (text) out.text = text.slice(0, 2000);
    if (tools.length) out.tools = tools;
    if (m.role === 'toolResult') { out.tool = m.toolName; out.error = Boolean(m.isError); }
    return out;
  });
}
