# Releasing

The build is automated via GitHub Actions
([`.github/workflows/release.yml`](.github/workflows/release.yml)).
A `git push` of a tag named `v<semver>` runs the full test+build, produces
the `.vsix`, and creates a GitHub Release with it attached.

**Publishing to the Marketplace is done manually** — you download the
`.vsix` from the GitHub Release and upload it through the web UI. No
Personal Access Token needed. (If you ever want fully automated publishing,
see the commented-out step at the bottom of `release.yml`.)

## One-time setup

### 1. Marketplace publisher / GitHub owner

This repo is wired to:
- Marketplace publisher: **`CarlosJunior1992`**
- GitHub owner: **`carlosdealmeida`**

The publisher already exists at <https://marketplace.visualstudio.com/manage>.
If you fork or rename, search the repo for those values and update
`package.json`, `README.md`, and this file.

### 2. Replace the marketplace icon

`media/icon.png` is currently a 1×1 transparent placeholder. Replace it with a
real 128×128 (or 256×256) PNG. See the icon brief in `media/README.md`.

## Cutting a release

Requisito: Node **22.12+** (local e CI). O `@vscode/vsce` 4 faz `require()` de módulo ESM e
quebra com `ERR_REQUIRE_ESM` em Node mais antigo, inclusive no 22.1 — o `engines: >= 22` do
pacote não basta. Nesta máquina o Node vem do nvm-windows (`nvm use 22.23.3`).

```bash
# 1. Validate the Claude Code bridge mod before the bump: a failure here leaves
#    no version commit or tag to undo (CI has no `claude`; run from a normal terminal)
npm run mod:dev
claude plugin validate "$(pwd)/dist/mod/todos-panel-bridge"

# 1b. Bump the version
npm version patch    # or minor, major. updates package.json + creates a tag

# 2. Edit CHANGELOG.md — add a "[X.Y.Z] - YYYY-MM-DD" section above the previous one.
$EDITOR CHANGELOG.md
git add CHANGELOG.md
git commit --amend --no-edit   # fold the changelog into the version-bump commit
VERSION=$(node -p "require('./package.json').version")
git tag -fa "v$VERSION" -m "v$VERSION"   # -a matters: see note below

# 3. Push
git push origin master --follow-tags

# 4. Confirm the tag reached the remote (this is what triggers the workflow)
git ls-remote --tags origin "v$VERSION"
```

> **Why `-fa` and not `-f`:** the amend in step 2 moves the branch, so the tag
> `npm version` created must be recreated. A plain `git tag -f` produces a
> *lightweight* tag, and `git push --follow-tags` only pushes *annotated* tags —
> the tag silently never leaves your machine and the Release workflow never
> fires (this happened on 0.13.0). `-a` keeps the tag annotated. If step 4
> prints nothing, push the tag explicitly: `git push origin "v$VERSION"`.

The `Release` workflow will:
1. Verify the tag matches `package.json` version.
2. Run `npm test` + `npm run build`.
3. `vsce package` → produces `claude-todos-X.Y.Z.vsix`.
4. Create a GitHub Release with the `.vsix` attached and `CHANGELOG.md` as the body.

## Publishing to the VS Code Marketplace

O workflow publica sozinho quando o secret `VSCE_PAT` existe (mesmo padrão do
Open VSX e do JetBrains: sem o secret, o passo é pulado e o `.vsix` continua
anexado ao GitHub Release para upload manual).

### One-time setup (automação)

1. **Organização no Azure DevOps** — o PAT do Marketplace vem de lá, não do
   GitHub. Crie/entre em <https://dev.azure.com> com a **mesma conta Microsoft**
   dona do publisher `CarlosJunior1992`.
2. **Personal Access Token** — em `User settings → Personal access tokens →
   New Token`:
   - **Organization:** `All accessible organizations` (obrigatório — com uma
     org só, o `vsce` recusa o token);
   - **Scopes:** `Custom defined` → marque **Marketplace → Manage**;
   - **Expiration:** máximo 1 ano. Anote a data: quando expirar, o passo de
     publicação falha e é só gerar outro e atualizar o secret.
3. **Secret no GitHub** — `Settings → Secrets and variables → Actions → New
   repository secret`, nome `VSCE_PAT`, valor do token. Ou pela CLI:
   ```bash
   gh secret set VSCE_PAT -R carlosdealmeida/claude-todos-vscode
   ```

A partir daí, cada tag `v*` publica nos três marketplaces sozinha.

### Upload manual (fallback / primeira publicação)

1. Abra o GitHub Release e baixe `claude-todos-X.Y.Z.vsix`.
2. Vá em <https://marketplace.visualstudio.com/manage> e entre.
3. **Primeiro release:** `New extension → Visual Studio Code` → suba o `.vsix`.
4. **Updates:** ache a extensão → menu `...` → `Update` → suba o `.vsix` novo.
5. O Marketplace relê `README.md` e `CHANGELOG.md` de dentro do `.vsix`
   automaticamente — nada a fazer para os docs.

A verificação leva alguns minutos; a listagem entra no ar quando passa.

## JetBrains Marketplace

O release por tag também builda o plugin JetBrains (`claude-todos-jetbrains-X.Y.Z.zip`,
anexado ao GitHub Release) e — quando os secrets existem — assina e publica via
`signPlugin`/`publishPlugin`.

### One-time setup

1. **Vendor**: crie o vendor em <https://plugins.jetbrains.com> (mesma conta do GitHub
   funciona). O plugin id `com.carlosdealmeida.claude-todos` é imutável após a primeira
   publicação.
2. **Chaves de assinatura** (uma vez). O `zip-signer` usado pelo `signPlugin` exige a
   chave em forma RSA (PKCS#1) — `genpkey` sozinho produz PKCS#8, por isso o passo
   intermediário de conversão:

   ```bash
   openssl genpkey -aes-256-cbc -algorithm RSA -out private_encrypted.pem -pkeyopt rsa_keygen_bits:4096
   openssl rsa -in private_encrypted.pem -out private.pem
   openssl req -key private.pem -new -x509 -days 3650 -out chain.crt -subj "/CN=carlosdealmeida"
   ```

3. **Secrets no GitHub** (Settings → Secrets → Actions):
   - `JB_MARKETPLACE_TOKEN` — token permanente de <https://plugins.jetbrains.com/author/me/tokens>
   - `JB_CERTIFICATE_CHAIN` — conteúdo de `chain.crt`
   - `JB_PRIVATE_KEY` — conteúdo de `private.pem` (a forma RSA convertida)
   - `JB_PRIVATE_KEY_PASSWORD` — a senha usada no `genpkey`

   > **Configure os secrets (ou pelo menos o `JB_MARKETPLACE_TOKEN`) somente APÓS a
   > primeira submissão manual ser aprovada** — com o token presente, um push de tag
   > tenta `publishPlugin` contra um plugin que ainda não existe no marketplace e o job
   > falha (o Release em si sobrevive, mas o run fica vermelho). Ver "Primeira
   > publicação (manual)" abaixo.

   Sem os secrets, o passo de publicação é pulado silenciosamente — o zip continua no
   GitHub Release para upload manual.

### Primeira publicação (manual)

1. **Pré-condição: o smoke humano do plugin** (gate SP1+SP2 — ver
   `docs/specs/2026-07-17-jetbrains-port-overview.md`): `cd jetbrains && gradlew runIde`,
   abrir um projeto com sessões Claude Code e validar painel/tema/picker/clique/toasts/hook.
   Não submeter ao marketplace um plugin que nunca abriu num IDE real.
2. Baixe o `.zip` do GitHub Release e faça o upload em
   <https://plugins.jetbrains.com/plugin/add> (categoria: Tools integration).
3. Aguarde a revisão inicial da JetBrains (~2 dias úteis).

### Updates

Automáticos: a cada tag `v*`, o workflow assina e publica (aparece como update pendente de
revisão leve no marketplace). Confira o passo "Publish to JetBrains Marketplace" no run.

O `.zip` anexado ao GitHub Release em si **não é assinado** (a assinatura acontece no
`signPlugin` do passo de publish ao marketplace) — instalar esse zip manualmente num IDE
recente pode exibir aviso de plugin não assinado, o que é esperado.

## Removing a version

From <https://marketplace.visualstudio.com/manage>, open the extension and
use the `...` menu to unpublish or remove a specific version.
