# Origem dos logos

Logos baixados em 2026-12-02 de sites oficiais das marcas (só requisições ao domínio da própria marca).
A etapa de simple-icons (npm) NÃO foi usada: a instalação foi negada pelo classificador de permissões e não foi repetida por nenhum meio.

Nota sobre a 1ª rodada: as requisições usaram um User-Agent de navegador. A 2ª rodada usa um User-Agent identificando o cliente (`ControleContas-LogoFetch/1.0`). Respostas 403/406 não foram contornadas.

| Arquivo | Marca | Origem | Observação |
|---|---|---|---|
| mercadopago.svg | Mercado Pago | mlstatic.com (assets do site mercadopago.com.br), logo-v3-full | SVG oficial |
| visa.png | Visa | cdn.visa.com (site visa.com.br), logo azul | PNG 208x68 |
| chatgpt.png | ChatGPT | apple-touch-icon do openai.com | PNG 180x180 |
| shopee.png | Shopee | favicon do shopee.com.br | PNG 32x32, baixa resolução |
| havan.svg | Havan | havan.com.br (tema do site), logo-havan-slim-sidebar | SVG |
| loccitane.svg | L'Occitane | br.loccitane.com, logo.svg | SVG |
| livelo.svg | Livelo | images.contentstack.io (site livelo.com.br), positive-logo | SVG |
| veloe.svg | Veloe | images.ctfassets.net (site veloe.com.br), Logo_Veloe | SVG |
| dolcegusto.png | Dolce Gusto | apple-touch-icon do dolcegusto.com.br | PNG 180x180, ícone do app |
| organizze.png | Organizze | apple-touch-icon do organizze.com.br | PNG 180x180, ícone do app |
| nubank.jpg | Nubank | favicon do nubank.com.br (datocms, 96px), arquivo é JPEG com extensão .ico | JPEG 96x96 |
| bb.png | Banco do Brasil | favicon.ico do bb.com.br, maior quadro (Pillow) | PNG 32x32, baixa resolução |
| elo.png | Elo | new_logo.ico do elo.com.br, maior quadro (Pillow) | PNG 255x256 |
| amazon.png | Amazon | favicon.ico do amazon.com.br, maior quadro (Pillow) | PNG 48x48 |
| google.png | Google | googlelogo_color_272x92dp.png do google.com | PNG 272x92, wordmark colorido |
| nissei.png | Nissei | /wp-content/uploads/2021/01/60.png do nissei.com.br | PNG 60x60 |
| bbseguros.svg | BB Seguros | /themes/custom/bbseg/images/fav.svg do bbseguros.com.br | SVG |
| festval.png | Festval | icone 512px em campanha.festval.com (domínio da marca), linkado por festval.com | PNG 512x512 |
| hevy.png | Hevy | favicon.ico do hevy.com, maior quadro (Pillow) | PNG 48x48 |
| brasilparalelo.svg | Brasil Paralelo | bp-logo.svg do brasilparalelo.com.br | SVG, fill forçado em #000000 (o original não tinha fill explícito) |

Cores em `manifest.json`: para SVG e PNG da marca conhecida, a cor vem do próprio arquivo ou da marca conhecida.
Para entradas com `"file": null` a cor é de referência aproximada, não verificada na fonte. Para rasters novos (Elo, Nubank, Amazon, BB, Festval) a cor é aproximada.

## Ausentes (`file: null` no manifest, inicial colorida na UI)

- Wellhub: wellhub.com retornou 403.
- iFood: ifood.com.br retornou 403.
- Uber: uber.com retornou 406.
- Mercado Livre: mercadolivre.com.br retornou 403.
- Mastercard: mastercard.com.br retornou 403.
- Raia Drogasil: raiadrogasil.com.br sem resposta (erro de conexão) e drogaraia.com.br 403.
- Pier: pier.com.br retornou 500 e pierseguros.com.br não tem logo utilizável.
- Adobe Lightroom: adobe.com retornou 403.

Recusados:
- nissei.com.br/favicon.ico é o logo do WordPress, não da Nissei. A Nissei foi obtida depois, do upload 60px do próprio site.
- O SVG da Elo disponível na home era só branco, sem cor oficial verificada. O Elo foi usado a partir do ícone do site.

## Patterns

Derivados dos memos de extratos OFX. Padrões específicos para evitar casamentos errados:
- ELO: não usar "ELO" puro (casa em VELOE). Usa "ELO CARD" e "CARTAO ELO".
- PIER: usa "PIER SEGUR" (não "PIER" puro).
- MERCADOLIV: casa "MP*MERCADOLIV" e "MERCADOLIVRE". Mercado Pago tem "MP " como prefixo em vários memos, mas não é usado como pattern para evitar conflito.
- IFD: "IFD " com espaço final.
- RAIA: "RAIA DROGASIL".
- NISSEI: "DROGARIAS NISSEI" e "NISCURITIBA" (memo truncado no extrato).
- CHATGP: casa "CHATGPT" e o memo truncado "ChatGP". HEVY e LIGHTR são usados para os demais memos do Google.
- Cobranças do Google Play/Billing aparecem como "DL GOOGLE ..." (ex.: ChatGPT, Hevy, Lightroom). O pattern "GOOGLE" é o último do manifest, e `brandOf` deve testar os patterns específicos antes dele.


## Rodada 3 (simple-icons, autorizada pelo usuario)
- ifood.svg: simple-icons 16.39.0, cor #EA1D2C
- uber.svg: simple-icons 16.39.0, cor #000000
- mastercard.svg: simple-icons 16.39.0, cor #EB001B
- hevy.svg: simple-icons 16.39.0, cor #000000
- shopee.svg: simple-icons 16.39.0, cor #EE4D2D

## Fornecidos pelo usuario
- wellhub-1536.webp
- mercado-libre-thumbnail--1538x1510--b612412b.webp
- raia.png
- ligthroom.png
