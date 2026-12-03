# Radium

> **Jukebox colaborativa & Karaoke TV self-hosted para house parties** — lê o QR Code na televisão, pesquisa qualquer música no YouTube Music pelo telemóvel e ouve tudo na TV sem anúncios, com letras sincronizadas em tempo real.

![Radium v1.0.0](https://img.shields.io/badge/release-v1.0.0-f27730?style=flat-square)
![Node.js](https://img.shields.io/badge/node-24%2B-191614?style=flat-square&logo=node.js&logoColor=f8f1e8)
![Fastify](https://img.shields.io/badge/api-Fastify_5-191614?style=flat-square&logo=fastify&logoColor=f8f1e8)
![React](https://img.shields.io/badge/web-React_19-191614?style=flat-square&logo=react&logoColor=ff9a44)
![Self-Hosted](https://img.shields.io/badge/deploy-Self--Hosted_A53_%2F_Pi_%2F_Docker-f27730?style=flat-square)

---

## Demo da Aplicação

![Demo do Radium em funcionamento: ecossistema HomeApps, pedidos em tempo real entre telemóvel e TV, votos e modo Karaoke sincronizado](docs/media/radium-demo.gif)

> **[Ver vídeo demo em HD (`radium-demo.mp4`) na Release v1.0.0](https://github.com/GuilhermeAlves-D3V/Radium/releases/tag/v1.0.0)** — inclui o fluxo completo entre TV e telemóvel em split-screen, pedidos instantâneos via SSE, votação na fila e Modo Letra / Karaoke.

---

## Como funciona na prática

1. **Ligas a TV em `/tv`** (browser nativo da TV ou Raspberry Pi por HDMI) — aparece o palco da festa com a música atual, fila ao vivo e um **QR Code gerado localmente**.
2. **Os convidados apontam a câmara** (ligados ao Wi-Fi da casa) e abrem `/` no telemóvel — sem apps para instalar, sem logins e sem contas.
3. **Pesquisam e pedem com 1 toque** — catálogo completo do YouTube Music com capa e duração. Pedir uma música já na fila soma automaticamente um voto (`🔥`).
4. **A música toca na TV sem anúncios** — streaming direto de áudio via `yt-dlp` (com fallback automático para YouTube IFrame se alguma faixa exigir).
5. **Cantam em Modo Letra / Karaoke** — botão **`Letra`** diretamente na TV com letras sincronizadas linha-a-linha (`LRCLIB` LRC + fallback `YouTube Music`).

---

## Screenshots

| Palco Principal da TV (`/tv`) | Modo Letra / Karaoke (`/tv`) |
| :---: | :---: |
| ![Ecrã Principal na TV](docs/media/tv-stage.png) | ![Modo Karaoke na TV](docs/media/tv-karaoke.png) |

<p align="center">
  <img src="docs/media/mobile-remote.png" alt="Interface mobile para convidados" width="320" />
</p>

---

## Funcionalidades principais

- **Pesquisa YouTube Music gratuita & sem API keys**: `youtubei.js` com cache de pesquisa e importação de playlists do YouTube/YouTube Music como música de fundo quando a fila esvazia.
- **Autoplay inteligente**: se a fila e a playlist de fundo estiverem vazias, o Radium escolhe automaticamente faixas relacionadas para a música nunca parar.
- **Streaming de áudio direto sem anúncios (`/api/stream/:videoId`)**: proxy Fastify com suporte a `Range` (`206 Partial Content`), renovação automática de URLs expirados e fallback instantâneo para YouTube IFrame.
- **Modo Letra / Karaoke sincronizado (`/api/lyrics`)**: parser LRC (`[mm:ss.xx]`) alimentado pelo [LRCLIB](https://lrclib.net/) com scroll automático centrado na frase ativa e fallback para letras do YouTube Music.
- **Tempo real via SSE (`/api/events`)**: qualquer pedido, voto `🔥`, remoção ou skip atualiza todos os telemóveis e a TV no mesmo instante.
- **Controlo certo no sítio certo**: telemóveis pesquisam, pedem, votam e gerem a fila (sem poder passar à frente ou pausar a festa); play/pause/skip/karaoke vivem na TV.
- **QR Code offline**: gerado em alta definição no próprio browser com o IP local da rede Wi-Fi detetado automaticamente.

---

## Ecossistema HomeApps

O **Radium** faz parte do meu ecossistema pessoal de **HomeApps** self-hosted — aplicações leves construídas para correr 24/7 em hardware reaproveitado dentro da rede de casa (Wi-Fi + Tailscale), sem dependências de cloud nem subscrições:

```mermaid
flowchart LR
  subgraph A53["Samsung Galaxy A53 5G (Termux ARM64 · PM2)"]
    STATUS["a53-status (:3000)<br/>Monitorização do servidor"]
    DROP["a53-drop (:3001)<br/>Partilha LAN de ficheiros"]
    RADIUM["Radium (:4100)<br/>API Fastify · PWA · Stream · Lyrics"]
  end

  subgraph PI["Raspberry Pi 4B"]
    CASA["CasaApp (Go + React)<br/>IoT familiar & câmaras"]
  end

  TV["TV Hisense VIDAA OS<br/>Ecrã /tv + Colunas da Sala"]
  GUESTS["Telemóveis no Wi-Fi<br/>QR Code → /"]

  RADIUM -->|"Audio MP4 + SSE + Lyrics"| TV
  GUESTS -->|"Pesquisa + Pedidos + Votos 🔥"| RADIUM
  PI -.->|"Fallback HDMI para /tv"| TV
```

| Serviço | Hardware | Stack | Papel no ecossistema |
| :--- | :--- | :--- | :--- |
| **Radium** | Samsung A53 5G (`:4100`) | Fastify, React 19, `yt-dlp`, `youtubei.js`, LRCLIB | Rádio colaborativa, jukebox de festa e karaoke na TV |
| **a53-status** | Samsung A53 5G (`:3000`) | Node.js + App Android | Telemetria de CPU/RAM/serviços e alertas do servidor |
| **a53-drop** | Samsung A53 5G (`:3001`) | Node.js + SSE + App Android | Partilha instantânea de ficheiros e clipboard na LAN |
| **CasaApp** | Raspberry Pi 4B (`:8080`) | Go + React + SQLite + go2rtc | Painel IoT familiar (EVs, luzes, portões, câmaras) |

---

## Arranque Rápido

### Requisitos
- **Node.js 22+** (testado em Node 24 e Node 26)
- **`yt-dlp`** no `PATH` (opcional mas altamente recomendado para áudio direto sem anúncios; instala com `pip install -U yt-dlp`)

### 1. Desenvolvimento local
```bash
git clone https://github.com/GuilhermeAlves-D3V/Radium.git
cd Radium
npm install
npm run dev
```
- **Telemóveis / Comando**: `http://localhost:5173`
- **Ecrã da TV**: `http://localhost:5173/tv`

### 2. Produção / Home Server (A53 Termux, Raspberry Pi ou Linux com PM2)
```bash
npm install
npm run build
RADIUM_PUBLIC_URL=http://192.168.1.95:4100 HOST=0.0.0.0 PORT=4100 pm2 start apps/api/dist/server.js --name radium
pm2 save
```
*(Em produção, a API Fastify serve diretamente os ficheiros estáticos de `apps/web/dist` na mesma porta `4100`.)*

### 3. Docker Compose
```bash
RADIUM_PUBLIC_URL=http://192.168.1.95:4100 docker compose up -d --build
```

---

## Variáveis de Ambiente (`apps/api/.env`)

| Variável | Predefinição | Descrição |
| :--- | :--- | :--- |
| `PORT` | `4100` | Porta HTTP da API e da PWA |
| `HOST` | `0.0.0.0` | Interface de escuta |
| `RADIUM_PUBLIC_URL` | Detetado via IP LAN | URL impresso no QR Code da TV (ex.: `http://192.168.1.95:4100`) |
| `YTDLP_PATH` | Auto-detetado | Caminho explícito para o binário `yt-dlp` |
| `LOG_LEVEL` | `info` | Nível de logs do Fastify |

---

## API & Estrutura

```text
Radium/
├── apps/
│   ├── api/                 # Backend Fastify + TypeScript
│   │   └── src/
│   │       ├── server.ts         # Rotas REST, SSE (/api/events) e proxy /api/stream/:videoId
│   │       ├── jukeboxStore.ts   # Fila colaborativa, votos, fallback playlist e persistência
│   │       ├── youtube.ts        # Pesquisa YouTube Music, playlists e extração yt-dlp
│   │       └── lyrics.ts         # Cliente LRCLIB + parser LRC + fallback YouTube Music
│   └── web/                 # Frontend React 19 + Vite + PWA
│       └── src/
│           ├── App.tsx           # Vista mobile (/) e palco TV + Karaoke (/tv)
│           ├── api.ts            # Cliente HTTP + EventSource SSE com reconexão
│           └── styles.css        # Tema escuro carvão + laranja Radium (#f27730)
└── docs/media/              # GIF demo e screenshots usados neste README
```

### Principais endpoints
- `GET /health` — estado do servidor, disponibilidade de `yt-dlp` e URL público
- `GET /api/state` & `GET /api/events` — snapshot inicial e stream SSE em tempo real
- `GET /api/search?q=...` — pesquisa no YouTube Music
- `POST /api/queue`, `POST /api/queue/:id/vote`, `POST /api/queue/:id/action`, `DELETE /api/queue` — gestão colaborativa da fila
- `POST /api/player/control`, `POST /api/player/ended`, `POST /api/tv/heartbeat` — sincronização do player da TV
- `GET /api/stream/:videoId` — stream de áudio com suporte a `Range`
- `GET /api/lyrics` — letras sincronizadas LRC ou texto simples

---

## Testes

```bash
npm run typecheck
npm test
npm run build
```

---

Feito por [Guilherme Alves](https://github.com/GuilhermeAlves-D3V) para transformar qualquer sala numa pista de música e karaoke.
