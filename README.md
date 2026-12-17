# Lider Vendas — loja sincronizada

Loja e painel de administrador no mesmo aplicativo. **Quando Paulo altera um
preço ou estoque no painel, o cliente já vê o valor novo na loja, na hora** —
sem republicar nada.

## Como Paulo usa

- **Loja do cliente:** endereço principal do site (ex.: `https://lider-vendas.onrender.com`).
  É esse link que vai para os clientes (botão verde "Compartilhar loja com clientes").
- **Painel do administrador:** o mesmo endereço + `/admin`
  (ex.: `https://lider-vendas.onrender.com/admin`).
  Entra só com a senha. Lá ele altera custo, preço de venda, estoque e
  descrição de cada produto, vê lucro/margem, registra venda (baixa o estoque)
  e pode desfazer uma venda.
- Depois de tocar em **Salvar** e aparecer "✓ Salvo!", o preço novo já está
  valendo para os clientes.

## Trocar a senha do painel

A senha fica na variável de ambiente `ADMIN_PASSWORD` do Render:
Render → serviço `lider-vendas` → **Environment** → edite `ADMIN_PASSWORD` →
**Save, rebuild, and deploy**. A senha nova vale assim que o site voltar.
Não existe usuário, é só a senha.

## Como funciona (parte técnica)

- Node.js ≥ 22.5, sem framework; único pacote: `pg`.
- Com `DATABASE_URL` usa PostgreSQL (Neon gratuito) — é o modo da hospedagem,
  os dados não se perdem quando o site reinicia.
- Sem `DATABASE_URL` usa SQLite local em `data/` (teste no computador).
- Na primeira subida, o banco é populado com os 77 produtos do `seed.json`
  (preços/estoques atuais; custos zerados — preencher no painel).
- Vitrine busca os produtos em `GET /api/products` (sem custo/margem);
  painel usa `/api/admin/*` com cookie HttpOnly assinado.
- Fotos recortadas e fundos temáticos ficam em `public/fotos.js` (embutidos).

## Rodar local para teste

```bash
npm install
ADMIN_PASSWORD=teste npm start
# loja:  http://localhost:3000
# painel: http://localhost:3000/admin  (senha: teste)
```

## Publicar no Render

1. Suba esta pasta para um repositório no GitHub.
2. No Render: **New > Blueprint**, conecte o repositório (ele lê o `render.yaml`).
3. Defina `DATABASE_URL` (connection string do Neon) e `ADMIN_PASSWORD`.
4. Deploy. No plano gratuito o site pode demorar alguns segundos para
   "acordar" na primeira visita do dia.
