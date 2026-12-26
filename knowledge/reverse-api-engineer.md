---
title: Reverse API Engineer (skill global)
type: note
tags:
  - skill-global
  - ferramentas
  - reverse-engineering
permalink: aurumbit-portal/reverse-api-engineer
---

# Reverse API Engineer (skill global)

- [skill-global] Skill `reverse-api-engineer` clonada de https://github.com/kalil0321/reverse-api-engineer (MIT, v0.19.0 no momento da instalação) para `~/.config/opencode/skills/reverse-api-engineer/` (SKILL.md + references/ + LICENSE.upstream), com notas de Windows/PowerShell acrescentadas. Como fica no diretório global do OpenCode, vale para qualquer projeto; o ID é `reverse-api-engineer`.
- [ferramenta] O que faz: um browser (manual, agente via Playwright/Chrome MCP/agent-browser) executa a tarefa no site, o tráfego vira HAR, e um modelo gera um cliente HTTP tipado (Python, JS/TS, Go, Java, C#, PHP, Ruby, C, PowerShell). Modos: `agent` (captura+gera), `manual` (usuário dirige), `engineer <run_id>` (regenera a partir de um HAR existente, sem navegar de novo). Comandos scriptáveis com `--json`/`--json-stream`: `agent`, `engineer`, `list`, `show`, `run`, `batch`.
- [instalação] CLI instalado globalmente com `uv tool install reverse-api-engineer --python 3.12` (uv via pip em `%APPDATA%/Python/Python314/Scripts/`; Python 3.12 gerenciado pelo uv porque o padrão da máquina é 3.14). Executável em `~/.local/bin/reverse-api-engineer.exe`, já adicionado ao PATH do usuário (`uv tool update-shell`). Verificado: `--version` = 0.19.0, `list --json` = `[]`, `agent --dry-run --headless` = status ok. Config em `~/.reverse-api/config.json`; corridas em `~/.reverse-api/runs/`.
- [config] Padrão atual: provider `chrome-mcp` (Chrome real do usuário, sem HAR, logo sem `engineer` posterior), SDK `claude`. Para sites públicos, `--headless` dispensa o Chrome aberto; com login, exige Chrome 146+ com remote debugging em `chrome://inspect/#remote-debugging`. `ANTHROPIC_API_KEY` ausente no ambiente é só `warn` no dry-run (SDK pode resolver via login Claude Code).
- [limites] Usar só quando não houver API/SDK oficial cobrindo a tarefa, e só em sites que o usuário pode acessar, respeitando termos e rate limits. HARs contêm cookies/tokens: nunca colar em chat, issue ou commit. Reiniciar captura quando credencial capturada expira — o cliente gerado deve ler credenciais de env/arquivo, nunca embutidas.
- [atualização] Para atualizar a skill: recopiar `skills/reverse-api-engineer/` do upstream sobre a pasta global e reaplicar as notas `Windows` do SKILL.md; para o CLI, `uv tool upgrade reverse-api-engineer`.

- relates_to [[Scripts e Ferramentas]]
