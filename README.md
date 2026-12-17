# Lider Vendas — loja pública (versão independente)

Site estático da loja Lider Vendas para compartilhar com clientes, sem marca de terceiros.
Catálogo com 77 produtos, busca, categorias, carrinho e pedido pelo WhatsApp (51) 99725-4096.

## Arquivos
- `index.html` — a loja inteira (CSS/JS embutidos, dados dos produtos embutidos)
- `assets/produtos/<id>.webp` — foto de cada produto
- `render.yaml` — configuração para publicar como Static Site no Render

## Publicar no Render
1. Subir esta pasta para um repositório no GitHub.
2. No Render: New → Blueprint (usa o `render.yaml`) ou New → Static Site apontando para o repositório, com Publish Directory = `.`
3. O endereço público sai como `https://lider-vendas.onrender.com` (se o nome estiver livre).

## Atualizar preços/estoques
Os dados ficam no array `PRODUCTS` dentro do `index.html` (nome, preço em centavos, estoque, descrição).
Para atualizar, editar esse array (ou pedir para gerar de novo a partir do administrador da loja) e republicar.
