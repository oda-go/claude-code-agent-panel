// Frases curtas, em português, para o que um agente está fazendo.

export function toolLabel(tool, t = {}) {
  switch (tool) {
    case 'Read': return `Lendo ${t.file || 'arquivo'}`;
    case 'Write': return `Criando ${t.file || 'arquivo'}`;
    case 'Edit':
    case 'MultiEdit':
    case 'NotebookEdit': return `Editando ${t.file || 'arquivo'}`;
    case 'Bash': return t.cmd ? `Rodando ${t.cmd}` : 'Rodando comando';
    case 'Grep':
    case 'Glob': return 'Procurando no código';
    case 'Skill': return `Skill ${t.skill || ''}`.trim();
    case 'Task':
    case 'Agent': return `Delegando para ${t.subagent || 'subagente'}`;
    case 'WebFetch': return `Lendo ${t.host || 'página web'}`;
    case 'WebSearch': return 'Pesquisando na web';
    case 'TodoWrite':
    case 'TaskCreate':
    case 'TaskUpdate': return 'Organizando tarefas';
    default:
      if (tool && tool.startsWith('mcp__')) return `Usando ${t.server || tool.split('__')[1]}`;
      return tool || 'Trabalhando';
  }
}

export function eventLabel(e) {
  const t = e.tool || {};
  switch (e.hook_event_name) {
    case 'SessionStart': return e.source === 'resume' ? 'Retomou a sessão' : 'Abriu uma sessão';
    case 'SessionEnd': return 'Encerrou a sessão';
    case 'UserPromptSubmit': return 'Novo pedido';
    case 'PreToolUse': return toolLabel(e.tool_name, t);
    case 'PostToolUse': return `${toolLabel(e.tool_name, t)} · ok`;
    case 'PostToolUseFailure': return `${toolLabel(e.tool_name, t)} · falhou`;
    case 'SubagentStart': return `Subagente ${e.agent_type || ''} começou`.trim();
    case 'SubagentStop': return `Subagente ${e.agent_type || ''} terminou`.trim();
    case 'TaskCreated': return `Tarefa criada: ${e.task_subject || ''}`;
    case 'TaskCompleted': return `Tarefa concluída: ${e.task_subject || ''}`;
    case 'Notification':
      return e.notification_type === 'permission_prompt' ? 'Pediu sua permissão' : 'Aguardando você';
    case 'Stop': return 'Terminou o pedido';
    case 'StopFailure': return `Parou com erro: ${e.error || ''}`;
    default: return e.hook_event_name;
  }
}
