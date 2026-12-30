![Prosa — chat em tempo real](.github/banner.png)

# Prosa — chat em tempo real

[![Testes](https://github.com/CodeWhispering/realtime-chat-ui/actions/workflows/testes.yml/badge.svg)](https://github.com/CodeWhispering/realtime-chat-ui/actions/workflows/testes.yml)

Chat em tempo real sobre **WebSocket** com salas, lista de quem está online, "digitando…", histórico recente, menções e links, e uma conexão que **se recupera sozinha**: se a rede cair, o que você escrever fica numa fila e é enviado quando voltar, sem duplicar. Servidor em Node.js com uma única dependência (`ws`) e interface em JavaScript puro.

> Este é o **nível 1** de uma série: o projeto #71 do portfólio vai evoluir este chat.

![Conversa com menção, código e link](screenshots/desktop.png)

## O problema

Um chat de demonstração funciona bem na rede da sua casa. O difícil é o mundo real: a conexão cai no elevador, o notebook dorme, duas pessoas escolhem o mesmo apelido, alguém cola 50 mensagens por segundo, outro site tenta abrir o WebSocket usando a sessão do visitante. Este projeto trata cada um desses casos, e os testes cobrem todos eles.

## Funcionalidades

### Conversa
- Três salas (`#geral`, `#dev`, `#off-topic`) com contagem de pessoas, troca sem sair do chat
- Lista de quem está na sala e avisos de entrada e saída
- **"Fulano está digitando…"**, que some ao enviar e expira sozinho se a pessoa parar sem avisar
- Histórico das últimas 100 mensagens de cada sala para quem chega
- **Menções** (`@Ana`, com destaque quando é você), **links** clicáveis e `código` inline. Tudo é montado com `textContent`: nada que outra pessoa digite vira HTML
- Mensagens agrupadas por autor, separadores de dia ("Hoje", "Ontem"), aviso de "novas mensagens" quando você está lendo o histórico, contador de não lidas no título da aba
- `Enter` envia, `Shift+Enter` quebra linha; campo cresce com o texto

### Conexão que se recupera
- Reconexão automática com **espera crescente e variação aleatória** (para mil clientes não voltarem no mesmo instante) e botão "Tentar agora"
- Ao voltar, **entra de novo na sala** e junta o histórico do servidor com o da tela
- Mensagens escritas sem conexão ficam marcadas "na fila" e são enviadas depois; cada uma tem um id, e o servidor **ignora reenvios**, então nada duplica
- Pulsação (ping/pong) no servidor derruba conexões mortas

### Servidor
- Validação de apelido (2 a 24 caracteres, sem símbolos) e de mensagem (até 1000 caracteres, sem caracteres de controle)
- **Apelido único por sala**, sem diferenciar maiúsculas e acentos ("João" e "joao" são o mesmo)
- **Limite de envio** em balde de fichas: rajadas curtas passam, enxurrada não ("Calma! Muitas mensagens seguidas.")
- **Verificação de origem** no WebSocket (bloqueia *cross-site WebSocket hijacking*), mensagem máxima de 8 KB, só no caminho `/ws`
- Toda a regra do chat fica em `server/hub.js`, sem rede: o servidor só traduz mensagens, o que deixa a lógica testável

## Tecnologias

- **Node.js** com **ws** (WebSocket) — única dependência de produção
- Interface em **JavaScript (ES Modules)**, HTML e CSS, com **Vite**
- **Vitest** (inclui testes com clientes WebSocket de verdade)
- Fonte **Figtree** pelo `@fontsource` (OFL)

## Estrutura

```
realtime-chat-ui/
├── server/
│   ├── hub.js         # Salas, apelidos, mensagens, digitando, histórico, limite de envio
│   ├── app.js         # HTTP + WebSocket, origem, pulsação, arquivos do site
│   └── index.js
├── src/
│   ├── main.js        # Interface
│   └── lib/
│       ├── connection.js  # Reconexão, fila e reentrada na sala
│       └── text.js        # Links, menções, código, linha do tempo
├── scripts/dev.js     # Sobe servidor + Vite juntos (Windows incluso)
└── tests/
```

## Instalação e execução

> **No Windows:** dois cliques em `iniciar.bat` instalam as dependências (só na primeira vez) e abrem o projeto.

Requisitos: **Node.js 20+** e npm.

```bash
git clone https://github.com/CodeWhispering/realtime-chat-ui.git
cd realtime-chat-ui
npm install
npm run dev     # servidor (3003) + interface em http://localhost:5173
```

Abra em duas janelas (ou num celular na mesma rede) para conversar. Para usar sem o Vite:

```bash
npm run build
npm start       # http://localhost:3003
```

### Configuração (`.env`)

| Variável | Padrão | Descrição |
|---|---|---|
| `PORT` | `3003` | Porta do servidor |
| `HOST` | `0.0.0.0` | `127.0.0.1` para aceitar só desta máquina |
| `ALLOWED_ORIGINS` | vazio | Outras origens que podem abrir o WebSocket (a do próprio servidor já é aceita) |

```bash
# Windows (PowerShell)
Copy-Item .env.example .env
# Linux/macOS
cp .env.example .env
```

As mensagens ficam na memória do servidor: reiniciar apaga o histórico. Persistência em banco fica para a evolução do projeto (#71).

## Testes

```bash
npm test
```

- **Regras (hub)**: apelidos e mensagens, limite de envio, entrar/sair/trocar de sala, apelido em uso, histórico limitado, reenvio sem duplicar, "digitando" que expira
- **Servidor real com clientes WebSocket**: conversa entre dois clientes com presença e digitando, origem de outro site recusada (403), caminho errado, origem extra autorizada, JSON inválido, tipo desconhecido e mensagem grande demais (fechamento 1009)
- **Interface**: links (inclusive pontuação no fim e esquemas perigosos), menções, agrupamento e dias, espera crescente, fila offline, reentrada na sala e reenvio depois do `welcome`

O teste de interface no Chrome abre **duas pessoas em navegadores separados**, conversa com menção, link e código, confere o "digitando…", tenta entrar com um apelido já usado, **derruba o servidor** no meio da conversa, escreve uma mensagem sem conexão e confere que ela chega quando o servidor volta.

## Capturas de tela

| Sem conexão: mensagem na fila | Entrada |
|---|---|
| ![Sem conexão](screenshots/offline.png) | ![Entrada](screenshots/gate.png) |

| Mobile | Menu no mobile |
|---|---|
| ![Mobile](screenshots/mobile.png) | ![Menu](screenshots/mobile-menu.png) |

## Projetos relacionados

Dois chats, com focos diferentes:

- **#19 Interface de chat em tempo real (este):** a experiência do usuário: salas, presença, reconexão e fila offline sem duplicar.
- [#71 Chat com WebSocket](https://github.com/CodeWhispering/websocket-chat): o protocolo: WebSocket escrito do zero sobre `node:http`, conversas diretas, menções e recuperação do que chegou enquanto estava fora.

## Licença

MIT. A fonte Figtree é distribuída sob a SIL Open Font License 1.1.
