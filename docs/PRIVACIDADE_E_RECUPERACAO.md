# Privacidade, backup e recuperação

Este documento descreve onde ficam os dados do aplicativo, como protegê-los, como fazer e restaurar cópias e como desfazer uma restauração. Nada aqui contém valores ou identificadores reais.

## 1. Categorias de dados (sem valores)

| Categoria | O que contém | Sensível |
|---|---|---|
| Banco local (`contas.sqlite`) | lançamentos de cartão, receitas, contas e saldos, cartões e limites, empréstimos e parcelas, categorias e regras, previsões, vínculos de extrato, conciliações, configurações, usuário e **hash** da senha (scrypt, nunca a senha), sessões (hash do token) | muito |
| Arquivos de entrada (pasta `Dados Base`) | extratos OFX/CSV e faturas PDF baixados dos bancos | muito |
| Cópias de backup (`backups/auto`) | cópias inteiras do banco (automáticas, manuais, de segurança, importadas) e `backup-status.json` (datas, nomes de arquivo e mensagens de erro, sem valores) | muito |
| Cópias criptografadas (`.ccbk`) | o banco inteiro, cifrado com a senha escolhida | protegido pela senha |
| `.env` | credencial inicial (`user_admin`, `pass_user_admin`), só lida se ainda não existe usuário | alto |
| `app/seed.local.js` e `app/test/local/` | semente e testes com dados reais do dono | muito |
| `servidor.log` | saída do servidor (sem valores financeiros) | baixo |

Nada disso vai para o Git: `.gitignore` cobre `*.sqlite*`, `Dados Base/`, `backups/`, `.env`, `*.log`, `seed.local.js` e `test/local/`. O comando `npm run privacy-check` (e o CI) falha se algum desses itens, ou algo que pareça token/chave/CPF válido, entrar no repositório; ele imprime só a regra e o caminho.

## 2. Proteções locais ativas

- O servidor escuta apenas em `127.0.0.1` e recusa `Host`/`Origin` de fora. Não abra portas nem acesso à LAN/internet.
- Login com scrypt e comparação em tempo constante; cookie `HttpOnly; SameSite=Strict`.
- Sessões: validade máxima (padrão 30 dias, `SESSION_MAX_DAYS`) **e expiração por inatividade** (padrão 7 dias, `SESSION_IDLE_MIN` em minutos). Sair ou trocar a senha encerra as sessões (a troca encerra as outras). Sessão expirada é apagada do banco.
- Limite de tentativas: 5 senhas erradas bloqueiam novas tentativas por um tempo crescente (HTTP 429). A importação de cópia criptografada tem o mesmo limite para senhas erradas.
- Toda resposta `/api` leva `Cache-Control: no-store`.
- Upload: só `.ofx`, `.csv` e `.pdf`; nome saneado (nunca sai da pasta de entrada); tamanho declarado acima de 20 MB é recusado (413) antes de ler; PDF só até 8 MB e com cabeçalho `%PDF-`. Corpos JSON têm limite de 10 KB (413).
- PDF: `pdftotext` roda **sem shell**, com tempo limite (6 s na leitura síncrona) e `maxBuffer`; lê o arquivo da pasta de entrada e escreve na saída padrão, então **não há arquivos temporários** para limpar. Conteúdo de PDF/OFX/CSV nunca é executado, só interpretado como texto.
- Pastas de cópia são criadas com modo `0700` e as cópias com `0600` (efeito em Linux/macOS; no Windows veja a seção 6).

## 3. Backup

- **Automático:** uma cópia por dia (`contas-auto-AAAA-MM-DD.sqlite`, `VACUUM INTO`), as 14 mais recentes; cada cópia criada passa por `integrity_check` antes de ganhar o nome final. Desligue com `AUTO_BACKUP=0`; pasta em `AUTO_BACKUP_DIR` (padrão `backups/auto` na raiz do projeto).
- **Manual:** botão "Fazer backup agora" em **Minha conta → Backup e privacidade** (`contas-manual-AAAAMMDD-HHMMSS.sqlite`): `VACUUM INTO` num temporário, `integrity_check`, renomeia só se válido.
- **Estado:** a mesma tela mostra a data da última cópia válida, o resultado, a pasta, a retenção e a última falha (guardada em `backup-status.json`, ao lado das cópias, para sobreviver a uma restauração). Falhas do backup automático também aparecem nos avisos.
- Cópias manuais, de segurança e importadas **nunca** são apagadas pela rotação (só os nomes `contas-auto-*`). Apague à mão o que não precisar mais.

## 4. Restauração assistida

Pela interface (aplicativo aberto):

1. **Minha conta → Backup e privacidade →** escolha a cópia e clique em **Restaurar…**.
2. Digite `RESTAURAR` para confirmar. O servidor valida a cópia (cabeçalho SQLite, `integrity_check`, `user_version` não maior que o do aplicativo, tabelas essenciais `users`, `tx`, `settings`, `imports`) e grava um marcador `contas.sqlite.restore-pending.json` ao lado do banco. **Nada muda ainda.** É possível cancelar o agendamento na mesma tela.
3. **Feche e abra o aplicativo.** Na partida, antes de abrir o banco, o aplicativo: confere de novo a cópia (mesmo hash do pedido); abre o banco atual e faz uma **cópia de segurança** `contas-pre-restore-AAAAMMDD-HHMMSS.sqlite` (se o banco atual estiver ilegível, guarda os arquivos brutos como `...-bruto.sqlite`); consolida e remove `-wal`/`-shm` (um WAL antigo ao lado de um arquivo novo seria reaplicado); copia a cópia escolhida ao lado do banco, valida e renomeia por cima; abre o banco e migra se o esquema for antigo (a migração faz seu próprio `contas.backup-vN.sqlite`).
4. O resultado (aplicada, migrada, cópia de segurança, ou o motivo de não ter sido aplicada) aparece em **Última restauração**. Se algo falhar, o banco atual **não é alterado**.

Por que na partida e não "a quente": no Windows um arquivo SQLite aberto (especialmente em WAL) não pode ser substituído com segurança; trocar antes de abrir elimina handles abertos e arquivos auxiliares velhos.

Avisos importantes: a restauração troca **o banco inteiro**, inclusive o usuário e a senha, pelos da cópia; as sessões abertas valem só se existirem na cópia (provavelmente será preciso entrar de novo). Cópias de esquema antigo são migradas na partida; cópias de esquema **mais novo** que o do aplicativo são recusadas.

**Sem a interface (banco corrompido, aplicativo não sobe):** feche o aplicativo e rode, na pasta `app`, `node scripts/restore.js <nome-da-cópia> --confirm RESTAURAR` (sem argumentos, lista as cópias). Faz as mesmas validações e a mesma cópia de segurança; recusa se o banco estiver aberto por outro processo. Use `DB_PATH`/`AUTO_BACKUP_DIR` se você os personalizou.

## 5. Rollback (desfazer uma restauração)

A cópia de segurança `contas-pre-restore-*` é o estado exato de antes da troca. Para voltar: **Restaurar…** nessa cópia (mesmo fluxo; isso gera outra cópia de segurança, então nenhum estado se perde) ou o `scripts/restore.js` com o nome dela. O teste `V31` cobre o ciclo completo (restaurar, verificar, restaurar a cópia de segurança, verificar). Em caso de falha total, o arquivo `contas.backup-vN.sqlite` (feito antes de qualquer migração de esquema) e as cópias diárias continuam na pasta.

## 6. Cópia criptografada (opcional, para outro disco ou dispositivo)

- **Minha conta → Backup e privacidade → Cópia criptografada.** Informe uma pasta local que já exista (ex.: `D:\Backups`, um pendrive) ou um arquivo novo `.ccbk`, e uma senha de 10+ caracteres. O aplicativo faz `VACUUM INTO` num temporário, verifica, cifra e grava; nunca sobrescreve um arquivo existente. **Só caminhos locais**: caminhos de rede (`\\servidor`), URLs, caminhos relativos e a pasta servida pelo aplicativo são recusados. Nada é enviado para a nuvem.
- **A senha não é gravada** em arquivo, banco ou log. Sem ela a cópia não abre e não existe recuperação: guarde-a em um gerenciador de senhas.
- **Importar:** informe o caminho do `.ccbk` e a senha. O arquivo é decifrado e validado, e vira `contas-importado-*.sqlite` na pasta de cópias, de onde segue o fluxo normal de restauração.
- Observação: o texto simples existe por instantes num temporário `.export-*.tmp` na pasta de cópias (que já guarda cópias sem criptografia) e é apagado logo depois; apagar um arquivo não garante o apagamento físico em SSD, por isso proteja a pasta de cópias e o disco (seção 7).

**Formato do arquivo `.ccbk` (versão 1)**

| Bytes | Conteúdo |
|---|---|
| 0–3 | `CCBK` |
| 4 | versão do formato (`1`) |
| 5 | log2(N) do scrypt (`15`, ou seja N = 32768) |
| 6 | r do scrypt (`8`) |
| 7 | p do scrypt (`1`) |
| 8–23 | sal aleatório (16 bytes) |
| 24–35 | IV aleatório (12 bytes) |
| 36… | texto cifrado (AES-256-GCM do arquivo SQLite) |
| últimos 16 | etiqueta de autenticação GCM |

Chave de 32 bytes = `scrypt(senha em UTF-8 NFC, sal, N, r, p)`. Os 36 primeiros bytes são autenticados como dados associados (AAD): alterar qualquer byte do arquivo faz a decifração falhar. Parâmetros fora de 14 ≤ log2(N) ≤ 17, r = 8, p = 1 são recusados na importação (evita consumo absurdo de memória).

## 7. Proteção do disco (recomendação, nada é ativado automaticamente)

- **BitLocker** (Windows Pro/Enterprise) ou "Criptografia de dispositivo": criptografa o disco inteiro, protegendo banco, cópias e arquivos de entrada se o computador for perdido. Verifique em *Configurações → Privacidade e segurança → Criptografia de dispositivo* ou `manage-bde -status`. A decisão e a ativação são suas (guarde a chave de recuperação fora do computador).
- Mantenha a conta de usuário do Windows com senha e bloqueio de tela.
- Pastas `app/`, `backups/` e `Dados Base/` devem ser legíveis só pelo seu usuário. No Windows, em um PowerShell: `icacls "<pasta>" /inheritance:r /grant:r "$env:USERNAME:(OI)(CI)F"` (restringe ao seu usuário; revise antes de aplicar). O modo `0700`/`0600` que o aplicativo pede só tem efeito em Linux/macOS.
- Prefira guardar cópias criptografadas (`.ccbk`) em **outro dispositivo**; uma cópia na mesma máquina não protege contra perda do disco.
- Não coloque `backups/`, `Dados Base/` ou o banco dentro de pastas sincronizadas com a nuvem (OneDrive, Drive) sem criptografia.

## 8. Riscos residuais

- Quem tem acesso ao seu usuário do Windows lê o banco e as cópias sem criptografia (use BitLocker e bloqueio de tela).
- As cópias criptografadas só são seguras se a senha for forte e não for perdida.
- O histórico local antigo do Git (branches `historico-privado-*`) pode ter dados pessoais: nunca envie essas branches.
