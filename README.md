# Sowe API

API do **Sowe Studio**, feita em [NestJS](https://nestjs.com) + TypeScript. Cuida de autenticação, usuários e do calendário de agendamentos (integrado ao Zoho Calendar). É consumida pelo site: [Sowe-Site](https://github.com/Soweoff/Sowe-Site).

[![CI](https://github.com/Soweoff/sowe-backend/actions/workflows/ci.yml/badge.svg)](https://github.com/Soweoff/sowe-backend/actions/workflows/ci.yml)

## Arquitetura

```mermaid
flowchart LR
    Site["Site (React + Vite)<br/>Vercel"] -->|HTTPS + JWT| API["Sowe API (NestJS)<br/>Render"]
    API -->|Prisma| DB[("PostgreSQL<br/>Neon")]
    API -->|OAuth + REST| Zoho["Zoho Calendar"]
    API -->|GraphQL| Monday["Monday.com"]
```

| Tecnologia | Para que serve |
|---|---|
| NestJS 11 | Controllers, services, módulos, guards e validação |
| Prisma 5 + PostgreSQL (Neon) | Acesso ao banco (hoje só a tabela de usuários) |
| JWT + Passport | Autenticação por token (`Authorization: Bearer ...`) |
| bcrypt | Hash das senhas |
| Swagger | Documentação interativa em `/api` |
| Jest | Testes automatizados |

> Os eventos do calendário **não** são gravados no banco: ficam no Zoho Calendar e a API só lê e escreve neles.

## Endpoints

Documentação completa e testável em **`/api`** (Swagger). Resumo:

| Método | Rota | Acesso |
|---|---|---|
| `POST` | `/v1/auth/register` | Público (cria usuário `USER` e devolve o token) |
| `POST` | `/v1/auth/login` | Público (devolve `access_token`) |
| `GET` | `/v1/users` · `/v1/users/:id` | `ADMIN` |
| `POST` `PUT` `DELETE` | `/v1/users` · `/v1/users/:id` | `ADMIN` |
| `GET` | `/zoho/events?calendar=personal\|tnk_store&from=2026-12-01&to=2027-01-01` | `ADMIN` ou `planner` apenas no TNK |
| `GET` | `/zoho/events/:id?calendar=personal\|tnk_store` | `ADMIN` |
| `POST` `PUT` `DELETE` | `/zoho/events` · `/zoho/events/:id` | `ADMIN` |
| `GET` | `/metrics/youtube?days=30\|90\|365` | `ADMIN` ou `metrics` (totais dos canais + métricas do período; cache de 10 min) |
| `GET` | `/booking/slots` | Público (horários livres: seg–sex, 9h–18h, 1 h, de 24 h a 30 dias à frente) |
| `POST` | `/booking` | Público (pedido de reunião: entra no Zoho como "⏳ PENDENTE") |
| `GET` `POST` `DELETE` | `/booking/admin/pending` · `/booking/admin/:id/approve` · `/booking/admin/:id` | `ADMIN` ou `requests` (aprovar ou recusar pedidos) |
| `GET` `POST` `PATCH` `DELETE` | `/tasks` · `/tasks/report?days=7` · `/tasks/:id/complete` · `/tasks/:id/reopen` | `ADMIN` (missões do dia com XP, nível e relatório; cada usuário vê só as suas) |
| `GET` | `/monday/tasks` | `ADMIN` |
| `GET` | `/health` | Público (monitoramento) |

Papéis: `USER` (padrão) e `ADMIN`. O papel vai dentro do token JWT e é conferido no servidor pelo `RolesGuard`.

## Atualização da plataforma

Em bancos com o esquema anterior, a inicialização da API verifica as sete tabelas Studio antes de aceitar tráfego. Se faltar uma delas, executa o arquivo versionado `prisma/studio.sql` e confere o resultado. O arquivo precisa acompanhar o deploy na raiz do projeto, ao lado de `dist/`, dentro da pasta `prisma/`. A mensagem de sucesso no Render é `Studio v1 pronto (7/7 tabelas).`

O SQL usa um bloco atômico com trava transacional, sem remover dados ou alterar tabelas existentes. Em bancos que já têm as sete tabelas, a checagem não executa DDL. Se a conta usada pela API não puder criar tabelas, a agenda, os pedidos e as métricas administrativas seguem disponíveis. A mensagem `Studio v1 incompleto` indica que a migração ainda exige atenção. Execute manualmente o mesmo arquivo com um papel autorizado no banco de destino e reinicie a API.

```bash
npx prisma db execute --schema prisma/schema.prisma --file prisma/studio.sql
npx prisma generate
npm run build
npm test -- --runInBand
```

O SQL cria sete tabelas e relacionamentos em uma transação. Em um banco novo, use somente o fluxo de `db push` abaixo. Publique primeiro a API e depois o painel. Na reversão, volte as versões do site e da API e mantenha os dados criados.

| Recurso | Acesso e comportamento |
|---|---|
| `GET /studio/catalog` | Público. Os itens originais estão no site. A API acrescenta publicações e a seleção de destaques. |
| `GET /studio/me`, `GET /studio/client` | Perfil e histórico da conta autenticada. Sem custos internos ou identificador do Zoho no histórico. |
| `GET /studio/permissions`, `PUT /studio/permissions/:id` | Apenas ADMIN. A lista vazia de scopes revoga os módulos delegados. |
| `/studio/clients` | Listagem de contas para projects ou sales. |
| `/studio/projects` | projects cadastra projetos, envia versões e libera a entrega após aprovação. Só o cliente vinculado comenta ou aprova a versão corrente. |
| `/studio/sales` | sales registra lotes de até 100 vendas com referência única, valores inteiros em centavos e moeda explícita. Consulta por month no formato AAAA-MM. Exclusão corrige lançamentos locais. |
| `POST /studio/catalog`, `DELETE /studio/catalog/:id`, `PUT /studio/featured` | catalog publica, remove e escolhe até três destaques. |
| `POST /booking/mine` | Vincula o pedido à conta autenticada, usando o UID retornado pelo Zoho. Pedidos anônimos continuam em POST /booking. |

O StudioGuard lê as permissões do banco por requisição. ADMIN mantém o acesso integral. A permissão planner permite consultar apenas o calendário TNK em leitura. Recarregue o painel para atualizar o menu após alterar permissões.

O histórico registra solicitações feitas com login e decisões tomadas pela tela de pedidos. Alterações feitas diretamente no Zoho ficam fora desse histórico. Uma falha ao salvar a cópia local após uma ação no Zoho fica no log e não gera um segundo pedido. Não há sincronização automática de pagamentos, reembolsos ou pedidos externos.

## Calendário Zoho

A agenda usa datas de Brasília. Em `GET /zoho/events`, `from` é inclusivo e `to` exclusivo, ambos em `YYYY-MM-DD`. Sem datas, a API retorna o mês atual. O painel consulta até 62 dias e a API divide o intervalo em blocos de até 31 dias. A lista de pedidos pendentes cobre os últimos 31 dias, hoje e os próximos 30 dias.

A [listagem do Zoho](https://www.zoho.com/calendar/help/api/get-events-list.html) usa `Accept: application/json+large` para incluir as descrições. As notas da agenda pessoal, os eventos privados em detalhe e os participantes ficam restritos ao administrador. O formulário de edição envia a versão recebida em `etag`. Conflitos retornam HTTP 409.

O site continua usando `PUT /zoho/events/:id`. A API repassa só os campos alterados via [PATCH do Zoho](https://www.zoho.com/calendar/help/api/patch-partial-update-event.html). Omitir `description` conserva o texto. Enviar `""` o apaga. O status fica na primeira linha e é separado das notas na leitura.

Se a gravação não confirmar a descrição, a API consulta o evento uma vez. Se ainda houver divergência, retorna `warning`. Nesse caso, confira o evento antes de tentar novamente para evitar uma duplicata. Uma aprovação sem contato legível é interrompida.

## Segurança

- Senhas com **bcrypt**; o hash nunca é devolvido nas respostas.
- Rotas protegidas por `JwtAuthGuard` e, quando necessário, `RolesGuard` (`@Roles('ADMIN')`).
- `ValidationPipe` com `whitelist` e `forbidNonWhitelisted`: campos não previstos são recusados.
- **Limite de tentativas de login:** 5 senhas erradas por conta e IP (15 min) e 30 por conta (1 h), além de limites gerais por IP no login e no cadastro. O estado fica em memória e zera quando a API reinicia.
- Cabeçalhos de segurança (`X-Content-Type-Options`, `X-Frame-Options`, HSTS etc.) e CORS restrito aos domínios do site.
- Segredos só em variáveis de ambiente (nunca no repositório). Veja `.env.example`.

## Rodando localmente

Pré-requisitos: Node.js 22+ e um banco PostgreSQL (pode ser um banco gratuito da Neon).

```bash
npm install
cp .env.example .env        # preencha DATABASE_URL e JWT_SECRET
npx prisma generate
npx prisma db push          # cria as tabelas (o repositório não tem migrations)
npm run start:dev           # http://localhost:3000  ·  Swagger em /api
```

### Criar (ou trocar a senha do) administrador

```bash
# Linux/macOS
ADMIN_EMAIL=voce@email.com ADMIN_PASSWORD='uma-senha-forte' npm run create-admin
```

```powershell
# Windows (PowerShell)
$env:ADMIN_EMAIL="voce@email.com"; $env:ADMIN_PASSWORD="uma-senha-forte"; npm run create-admin
```

A senha precisa ter pelo menos 10 caracteres e nunca deve ser escrita no código.

## Variáveis de ambiente

| Variável | Obrigatória | Descrição |
|---|---|---|
| `DATABASE_URL` | Sim | Conexão PostgreSQL (Neon) |
| `JWT_SECRET` | Sim | Segredo para assinar os tokens (longo e aleatório) |
| `JWT_EXPIRES_IN` | Não | Validade do token (padrão `1d`) |
| `PORT` | Não | Porta (o Render define sozinho) |
| `CORS_ORIGINS` | Não | Domínios do site, separados por vírgula |
| `TRUST_PROXY_HOPS` | Não | Proxies na frente da API (padrão `1`); define qual IP aparece nos logs e nos limites |
| `ZOHO_CLIENT_ID` · `ZOHO_CLIENT_SECRET` · `ZOHO_REFRESH_TOKEN` | Para o calendário | Credenciais OAuth do Zoho |
| `ZOHO_CALENDAR_ID` · `ZOHO_TNK_STORE_CALENDAR_ID` | Para o calendário | IDs dos calendários `personal` e `tnk_store` |
| `ZOHO_PERSONAL_NOTIFICATION_EMAIL` | Não | E-mail que recebe os avisos dos eventos |
| `ZOHO_ACCOUNTS_URL` · `ZOHO_CALENDAR_API_URL` | Não | Só se a conta Zoho não for da região `.com` |
| `YOUTUBE_API_KEY` | Para as métricas | Chave da YouTube Data API v3 |
| `GOOGLE_CLIENT_ID` · `GOOGLE_CLIENT_SECRET` · `YOUTUBE_TOKENS` | Para os períodos | OAuth do YouTube Analytics (um refresh token por canal: `UCid=token,...`) |
| `YOUTUBE_CHANNEL_IDS` | Não | IDs dos canais (vírgula); padrão: os 3 do estúdio |
| `MONDAY_TOKEN` | Para o Monday | Token da API do Monday |

## Scripts

| Comando | O que faz |
|---|---|
| `npm run start:dev` | Servidor com recarga automática |
| `npm run build` | Compila para `dist/` |
| `npm run start:prod` | Roda a versão compilada |
| `npm test` | Testes unitários (Jest) |
| `npm run lint` | ESLint |
| `npm run create-admin` | Cria/atualiza o administrador |

## Testes e integração contínua

O workflow `.github/workflows/ci.yml` roda a cada push e pull request: instala as dependências, gera o Prisma Client, compila e executa os testes. Os testes cobrem autenticação, usuários, regras de acesso por papel, limite de tentativas e a lógica de cache de token e novas tentativas do Zoho.

## Deploy

- **API:** Render (Web Service Node). Configure as variáveis acima no painel do Render. Sugestão de comandos (confira os seus): build `npm install && npx prisma generate && npm run build`, start `npm run start:prod`.
- **Banco:** Neon (PostgreSQL).
- No plano gratuito do Render a API hiberna por inatividade (a primeira requisição pode levar cerca de 1 minuto). Um monitor chamando `/health` a cada 5 minutos evita isso.

## Estrutura

```
src/
  auth/        login, cadastro, JWT, guards de autenticação e de papéis
  users/       CRUD de usuários (somente ADMIN)
  zoho/        integração com o Zoho Calendar (token em cache, novas tentativas)
  monday/      integração com o Monday
  metrics/     métricas dos canais do YouTube
  booking/     agendamento com aprovação no Zoho
  studio/      portal, permissões, projetos, catálogo e vendas
  tasks/       missões do dia (tabela `Task`): XP, nível, sequência e relatório
  health/      rota de monitoramento
  common/      filtros, interceptors, middlewares e utilidades de segurança
prisma/        schema e PrismaService
scripts/       utilitários (create-admin)
```
