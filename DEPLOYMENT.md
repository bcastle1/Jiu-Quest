# JiuQuest Deployment

## GitHub Pages

This app is configured for GitHub Pages with the custom domain:

```text
jiuquest.com
```

The app ships `public/CNAME`, so Vite copies `CNAME` into `dist/` during build. The GitHub Actions workflow in `.github/workflows/deploy-pages.yml` builds the React app and deploys `dist` to GitHub Pages on every push to `main`.

The workflow runs the arena/persistence regression tests before publishing and writes `release.json` with the exact Git commit and Actions run. After deployment, verify `https://jiuquest.com/release.json` against the release commit and exercise the arena on the custom domain. A successful build alone does not verify the deployed experience.

For a scoped release while other merged changes await publication, branch from the live `release.json` commit and merge the reviewed PR with a merge commit. A `Pages-Source: <full PR head SHA>` trailer in that merge commit selects its second parent for the production build. The workflow tests and builds that checkout, and the existing `github-pages` environment publishes from `main`. The live receipt identifies the deployed source in `commit` and the Actions revision in `workflowCommit`. Without the trailer the workflow builds the triggering revision as usual.

## Device-local admin code

GitHub Pages builds read the `ADMIN_CODE_VERIFIER` Actions secret. To rotate the code, generate a random 16-byte salt as lowercase hex. Derive 32 bytes with PBKDF2-HMAC-SHA256 using 600,000 iterations, the trimmed code as the password and the UTF-8 salt text as the salt. Store `salt:hex_digest` in the secret and deploy. Local builds can set `VITE_ADMIN_CODE_VERIFIER` to the same format. The browser checks this verifier to open settings saved on the device.

## Arena artwork

The arena uses original generated anime position illustrations, with reviewed body proportions, as settled outcome snapshots. They are not continuous motion capture or a frame-by-frame demonstration of every technique. `src/arena/outcome.js` owns physical top/control roles independently of the player's perspective.

Clean position plates live in `public/assets/arena/base`. `src/arena/appearance.js` maps per-athlete skin, hair, belts, patches and aura to authored coordinates; four isolated source fabric hues keep the two gi jackets and trousers independent. Hair/head atlas layouts live in `public/assets/arena/hair/atlas-layout.json` and `front-atlas-layout.json`; the overhead side-control view uses dedicated frontal hair. Replacing a position plate requires rechecking its coordinates and both participant roles, not simply replacing the PNG.

Before releasing artwork, inspect all eight positions with contrasting gi and skin colors, multiple hairstyles, and reversed control. Check the actual composed canvas for extra limbs, elongated necks/torso, detached hair, color leaking onto the mat, and mismatched athlete identity. The original illustration, clean plate, masks and visible result must agree. No external image generation service is called during gameplay.

## Required GitHub Settings

1. Create or open the GitHub repository for this project.
2. Push the local repo to the `main` branch.
3. Go to `Settings -> Pages`.
4. Set `Build and deployment` to `GitHub Actions`.
5. Set the custom domain to `jiuquest.com`.
6. After DNS validates and the certificate is issued, turn on `Enforce HTTPS`.

GitHub says DNS propagation can take up to 24 hours, and custom-domain HTTPS can take time to provision after the records are correct.

## Namecheap DNS Records

For apex domain hosting at `jiuquest.com`, add these host records in Namecheap Advanced DNS.

```text
Type   Host  Value                         TTL
A      @     185.199.108.153               Automatic
A      @     185.199.109.153               Automatic
A      @     185.199.110.153               Automatic
A      @     185.199.111.153               Automatic
AAAA   @     2606:50c0:8000::153           Automatic
AAAA   @     2606:50c0:8001::153           Automatic
AAAA   @     2606:50c0:8002::153           Automatic
AAAA   @     2606:50c0:8003::153           Automatic
CNAME  www   <github-user-or-org>.github.io Automatic
```

Replace `<github-user-or-org>` with the account or organization that owns the Pages repository.

Remove conflicting URL Redirect, Parking, extra A, extra AAAA, or duplicate `www` CNAME records for the same host. Extra records can block GitHub Pages verification and certificate provisioning.

## Browser Security

The public site stops showing "Not secure" after:

1. GitHub Pages custom domain is set to `jiuquest.com`.
2. Namecheap DNS points to GitHub Pages.
3. GitHub provisions the certificate.
4. `Enforce HTTPS` is enabled in GitHub Pages.

## Email Security Records

DMARC, SPF, and DKIM protect email sent from the domain. They do not control the browser padlock.

If `jiuquest.com` will not send or receive email yet, a defensive no-mail setup is:

```text
Type  Host    Value
TXT   @       v=spf1 -all
TXT   _dmarc  v=DMARC1; p=reject; adkim=s; aspf=s
MX    @       0 .
```

If the domain will send email through Google Workspace, Namecheap Private Email, Mailchimp, SendGrid, or another provider, use that provider's SPF and DKIM records instead, then keep DMARC aligned with the sending setup.
