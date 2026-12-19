import { useState, useRef } from 'react';
import { productApi, warehouseApi, inventoryApi } from '../services/apiService';

// Import du catalogue MaxiStore (dossier préparé : catalogue.json + images/<sku>.webp).
// Utilise la session déjà ouverte dans l'app : aucun mot de passe demandé.
// Nos produits ont un SKU « MS-… » : un produit déjà présent n'est jamais recréé.
// « Anciens produits » = tout produit dont le SKU ne commence pas par MS- ; ils vont à la corbeille (restaurables).

const PRICE_ON_REQUEST = 1; // convention déjà utilisée sur le site : 1 DA = prix sur demande
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const isRateLimit = (err) => err?.status === 429 || /too many/i.test(err?.message || '');
const PAUSE_BETWEEN = 2500; // ms entre deux produits : le serveur limite le nombre de requêtes
const WAITS = [30, 60, 120, 240, 300]; // secondes d'attente quand le serveur dit « trop de requêtes »

const fmt = (n) => (n == null ? 'Prix sur demande' : `${Number(n).toLocaleString('fr-FR')} DA`);

async function fetchAllProducts() {
  // Le serveur peut renvoyer moins de 100 par page (limite plafonnée) : on continue
  // tant qu'une page apporte de nouveaux produits, sans se fier à la taille de page.
  const byId = new Map();
  for (let page = 1; page < 200; page++) {
    const res = await productApi.getAll({ page, limit: 100 });
    await sleep(400);
    const list = Array.isArray(res) ? res : (res.products || res.data || []);
    const before = byId.size;
    for (const p of list) byId.set(p.id ?? p.product_id ?? p.sku, p);
    const total = Array.isArray(res) ? null : (res.total ?? res.pagination?.total);
    if (!list.length || byId.size === before || (total && byId.size >= total)) break;
  }
  return [...byId.values()];
}

// Le serveur refuse les noms de plus de 70 caractères : on coupe au dernier mot entier
const MAX_NAME = 70;
const shortName = (s) => {
  if (s.length <= MAX_NAME) return s;
  const cut = s.slice(0, MAX_NAME + 1);
  return cut.slice(0, cut.lastIndexOf(' ')).replace(/[\s\-–·,(]+$/, '');
};
const isDuplicateSku = (err) => /sku.*(already|exist)|already exists/i.test(err?.message || '');

function buildPayload(item, imageUrl, warehouseId) {
  const price = item.price ?? PRICE_ON_REQUEST;
  const short = item.specs.slice(0, 3).join(' · ');
  const full = item.specs.join('\n');
  const images = imageUrl ? [{ url: imageUrl, image_url: imageUrl, altText: item.name, displayOrder: 1 }] : [];
  return {
    name: shortName(item.name),
    sku: item.sku,
    brand: item.brand || undefined,
    categoryId: item.categoryId,
    currentPrice: price,
    price,
    productFees: 0,
    warehouseId,
    stock: item.stock,
    reorderLevel: 1,
    lowStockThreshold: 1,
    warrantyMonths: 3,
    shortDescription: short,
    fullDescription: full,
    description: full,
    images,
    image: imageUrl || '/products/placeholder.jpg',
    attributes: [],
    tags: [],
    metaTitle: shortName(item.name),
    metaDescription: short,
    isActive: true,
    status: 'active',
    featured: false,
    inStock: item.stock > 0,
  };
}

export default function ImportCataloguePage() {
  const [catalogue, setCatalogue] = useState(null);
  const [files, setFiles] = useState({});
  const [existing, setExisting] = useState(null);
  const [log, setLog] = useState([]);
  const [busy, setBusy] = useState(false);
  const [warehouses, setWarehouses] = useState([]);
  const [warehouseId, setWarehouseId] = useState(null);
  const [progress, setProgress] = useState('');
  const [photoSkus, setPhotoSkus] = useState([]);
  const [maj, setMaj] = useState(null); // mise-a-jour.json : nouveaux prix / stocks (G-Com)
  const stopRef = useRef(false);

  const addLog = (line) => setLog((l) => [line, ...l].slice(0, 600));

  const onFolder = async (e) => {
    const list = Array.from(e.target.files || []);
    const map = {};
    for (const f of list) map[f.webkitRelativePath.split('/').slice(1).join('/')] = f;
    if (!map['catalogue.json']) { alert('Ce dossier ne contient pas catalogue.json. Choisir le dossier Import-Site.'); return; }
    const data = JSON.parse(await map['catalogue.json'].text());
    setFiles(map);
    setCatalogue(data.items);
    // photos-a-changer.json (facultatif) : SKU dont la photo a été refaite
    setPhotoSkus(map['photos-a-changer.json'] ? (JSON.parse(await map['photos-a-changer.json'].text()).skus || []) : []);
    setMaj(map['mise-a-jour.json'] ? JSON.parse(await map['mise-a-jour.json'].text()) : null);
    await refreshExisting();
  };

  const refreshExisting = async () => {
    setProgress('Lecture des produits du site…');
    try {
      const all = await fetchAllProducts();
      setExisting(all);
      const wh = await warehouseApi.getAll();
      const list = Array.isArray(wh) ? wh : [];
      setWarehouses(list);
      setWarehouseId((cur) => {
        if (cur && list.some((w) => (w.id ?? w.warehouse_id) === cur)) return cur;
        // dépôt du site = n° 3 « Entrepôt Dely brahim Alger » (décision du propriétaire)
        const main = list.find((w) => Number(w.id ?? w.warehouse_id) === 3) || list.find((w) => w.is_default || w.isDefault || w.is_primary) || list.find((w) => w.is_active !== false) || list[0];
        return main ? (main.id ?? main.warehouse_id) : null;
      });
      setProgress('');
    } catch (err) {
      setProgress(`Erreur de lecture : ${err.message}`);
    }
  };

  const existingSkus = new Set((existing || []).map((p) => p.sku));
  const toCreate = (catalogue || []).filter((i) => !existingSkus.has(i.sku));
  // « Ancien » = absent de notre catalogue (pas de test sur le préfixe : un vieux produit Microsoft a aussi un SKU « MS-… »)
  const ourSkus = new Set((catalogue || []).map((i) => i.sku));
  const oldProducts = (existing || []).filter((p) => !ourSkus.has(p.sku));
  // Produits déjà sur le site dont la photo a été refaite
  const photoSet = new Set(photoSkus);
  const toRephoto = (existing || []).filter((p) => photoSet.has(p.sku));

  const updatePhotos = async () => {
    if (!window.confirm(`Remplacer la photo de ${toRephoto.length} produits sur le site ?`)) return;
    setBusy(true); stopRef.current = false;
    const bySku = Object.fromEntries((catalogue || []).map((i) => [i.sku, i]));
    let ok = 0, ko = 0;
    for (let n = 0; n < toRephoto.length; n++) {
      if (stopRef.current) { addLog('⏸ Arrêté.'); break; }
      const p = toRephoto[n];
      const item = bySku[p.sku];
      const name = p.name || p.product_name || p.sku;
      setProgress(`Photo ${n + 1} / ${toRephoto.length} : ${name}`);
      try {
        const file = item && files[item.image];
        if (!file) throw new Error('image introuvable dans le dossier');
        const up = await withRetry('image', () => productApi.uploadImage(file));
        const url = up?.url;
        if (!url) throw new Error("le serveur n'a pas renvoyé l'adresse de l'image");
        await withRetry('produit', () => productApi.update(p.id ?? p.product_id, {
          images: [{ url, image_url: url, altText: item.name, displayOrder: 1 }],
          image: url,
          // la fiche technique peut aussi avoir été corrigée (ex. carte graphique ajoutée)
          shortDescription: item.specs.slice(0, 3).join(' · '),
          fullDescription: item.specs.join('\n'),
          description: item.specs.join('\n'),
          metaDescription: item.specs.slice(0, 3).join(' · '),
        }));
        ok++; addLog(`🖼 ${name}`);
      } catch (err) {
        ko++; addLog(`✖ ${name} — ${err.message}`);
      }
      await sleep(PAUSE_BETWEEN);
    }
    setProgress(`Photos : ${ok} remplacées, ${ko} erreurs.`);
    await refreshExisting();
    setBusy(false);
  };

  // --- 5. Mise à jour prix + stock (mise-a-jour.json) et stock du dépôt n° 4 → dépôt du site (n° 3) ---
  const MAIN_WH = 3;          // « Entrepôt Dely brahim Alger » (décision du propriétaire)
  const WRONG_WH = 4;         // « Dépôt el harrouch » : ne doit pas porter le stock du site
  const whOf = (p) => (p.warehouse_stock || p.warehouseStock || []).map((w) => Number(w.warehouse_id));
  const majPlan = (() => {
    if (!existing) return [];
    const bySku = new Map(existing.map((p) => [p.sku, p]));
    const plan = new Map();
    for (const it of (maj?.items || [])) {
      const p = bySku.get(it.sku);
      if (p) plan.set(it.sku, { p, name: it.name, price: it.price, stock: it.stock });
    }
    for (const p of existing) {
      const wh = whOf(p);
      if (wh.includes(WRONG_WH) && !wh.includes(MAIN_WH) && ourSkus.has(p.sku)) {
        const e = plan.get(p.sku) || { p, name: p.name || p.product_name };
        e.move = true; plan.set(p.sku, e);
      }
    }
    return [...plan.values()];
  })();

  const readBack = async (id) => {
    const r = await productApi.getById(id);
    const p = r?.product || r?.data?.product || r?.data || r;
    return { price: Number(p.currentPrice ?? p.current_price ?? p.price), stock: Number(p.stock ?? p.total_stock ?? p.totalStock) };
  };

  const applyMaj = async () => {
    const nP = majPlan.filter((e) => e.price != null).length, nS = majPlan.filter((e) => e.stock != null).length, nM = majPlan.filter((e) => e.move).length;
    if (!window.confirm(`Mettre à jour ${majPlan.length} produits sur le site ?\n- ${nP} nouveaux prix\n- ${nS} stocks corrigés\n- ${nM} stocks déplacés vers le dépôt n° ${MAIN_WH}`)) return;
    setBusy(true); stopRef.current = false;
    let ok = 0, ko = 0;
    for (let n = 0; n < majPlan.length; n++) {
      if (stopRef.current) { addLog('⏸ Arrêté.'); break; }
      const e = majPlan[n];
      const id = e.p.id ?? e.p.product_id;
      setProgress(`Mise à jour ${n + 1} / ${majPlan.length} : ${e.name}`);
      const done = [];
      try {
        // 1) prix seul (indépendant du stock)
        if (e.price != null) {
          try { await withRetry('prix', () => productApi.update(id, { currentPrice: e.price, price: e.price })); }
          catch (err) { throw new Error(`prix : ${err.message}`); }
          done.push(fmt(e.price));
        }
        // 2) stock : par les lignes d'inventaire (un produit peut avoir une ligne en n° 3 ET en n° 4)
        if (e.stock != null || e.move) {
          let rows;
          try { const r = await withRetry('inventaire', () => inventoryApi.getAll({ product_id: id })); rows = Array.isArray(r) ? r : (r?.data || r?.stocks || []); }
          catch (err) { throw new Error(`lecture inventaire : ${err.message}`); }
          rows = rows.filter((r) => Number(r.product_id ?? id) === Number(id));
          const main = rows.find((r) => Number(r.warehouse_id) === MAIN_WH);
          const others = rows.filter((r) => Number(r.warehouse_id) !== MAIN_WH && Number(r.quantity) > 0);
          const target = e.stock != null ? e.stock : others.reduce((a, r) => a + Number(r.quantity), 0) + Number(main?.quantity || 0);
          try {
            if (main) {
              if (target > 0 && Number(main.quantity) !== target) await withRetry('stock', () => inventoryApi.adjustStock(main.id, { adjustment: target, type: 'set', reason: 'Mise à jour stock G-Com 19/12/2026' }));
              for (const r of others) await withRetry('stock', () => inventoryApi.adjustStock(r.id, { adjustment: Number(r.quantity), type: 'remove', reason: `Transfert vers dépôt n° ${MAIN_WH}` }));
            } else if (others.length === 1) {
              // une seule ligne ailleurs : on la passe au dépôt n° 3 avec la bonne quantité
              await withRetry('stock', () => productApi.update(id, { warehouseId: MAIN_WH, stock: target }));
            } else if (others.length > 1) {
              throw new Error('plusieurs lignes de stock hors dépôt n° 3 : à corriger à la main');
            } else {
              await withRetry('stock', () => productApi.update(id, { warehouseId: MAIN_WH, stock: target }));
            }
          } catch (err) { throw new Error(`stock : ${err.message}`); }
          done.push(`stock ${target} (dépôt n° ${MAIN_WH})`);
        }
        await sleep(400);
        const back = await withRetry('vérif', () => readBack(id));
        const bad = [];
        if (e.price != null && back.price !== e.price) bad.push(`prix lu ${back.price}`);
        if (e.stock != null && back.stock !== e.stock) bad.push(`stock lu ${back.stock}`);
        if (bad.length) throw new Error(`enregistré mais ${bad.join(', ')}`);
        ok++;
        addLog(`✔ ${e.name} — ${done.join(' — ')}`);
      } catch (err) {
        ko++; addLog(`✖ ${e.name}${done.length ? ` (fait : ${done.join(', ')})` : ''} — ${err.message}`);
      }
      await sleep(PAUSE_BETWEEN);
    }
    setProgress(`Mise à jour : ${ok} produits OK, ${ko} erreurs.`);
    await refreshExisting();
    setBusy(false);
  };

  // Réessaie automatiquement quand le serveur limite (429), en affichant le compte à rebours
  const withRetry = async (label, fn) => {
    for (let attempt = 0; ; attempt++) {
      try { return await fn(); }
      catch (err) {
        if (!isRateLimit(err) || attempt >= WAITS.length || stopRef.current) throw err;
        for (let s = WAITS[attempt]; s > 0; s--) {
          if (stopRef.current) throw err;
          setProgress(`Le serveur demande une pause (${label}) : reprise dans ${s} s…`);
          await sleep(1000);
        }
      }
    }
  };

  const createItems = async (items) => {
    setBusy(true); stopRef.current = false;
    let ok = 0, ko = 0, skipped = 0;
    for (let n = 0; n < items.length; n++) {
      if (stopRef.current) { addLog('⏸ Arrêté.'); break; }
      const item = items[n];
      setProgress(`Ajout ${n + 1} / ${items.length} : ${item.name}`);
      // Vérifie d'abord que le SKU est libre : évite d'envoyer une image pour rien
      try {
        const v = await withRetry('vérif SKU', () => productApi.validateSku(item.sku));
        if (v?.available === false) {
          skipped++; addLog(`↷ ${item.name} — déjà sur le site`); await sleep(600); continue;
        }
      } catch { /* vérification indisponible : on tente l'ajout */ }
      try {
        let url = null;
        const file = files[item.image];
        if (file) {
          const up = await withRetry('image', () => productApi.uploadImage(file));
          url = up?.url || null;
        }
        await withRetry('produit', () => productApi.create(buildPayload(item, url, warehouseId)));
        ok++; addLog(`✔ ${item.name} — ${fmt(item.price)}`);
      } catch (err) {
        if (isDuplicateSku(err)) { skipped++; addLog(`↷ ${item.name} — déjà sur le site`); }
        else { ko++; addLog(`✖ ${item.name} — ${err.message}`); }
      }
      await sleep(PAUSE_BETWEEN);
    }
    setProgress(`Terminé : ${ok} ajoutés, ${skipped} déjà sur le site, ${ko} erreurs.`);
    await refreshExisting();
    setBusy(false);
  };

  const trashOld = async () => {
    if (!window.confirm(`Mettre ${oldProducts.length} anciens produits à la corbeille ?\nIls disparaissent du site mais restent restaurables depuis la Corbeille.`)) return;
    setBusy(true); stopRef.current = false;
    let ok = 0, ko = 0;
    for (let n = 0; n < oldProducts.length; n++) {
      if (stopRef.current) { addLog('⏸ Arrêté.'); break; }
      const p = oldProducts[n];
      const id = p.id ?? p.product_id;
      setProgress(`Corbeille ${n + 1} / ${oldProducts.length} : ${p.name || p.product_name}`);
      try { await withRetry('corbeille', () => productApi.delete(id)); ok++; addLog(`🗑 ${p.name || p.product_name}`); }
      catch (err) { ko++; addLog(`✖ ${p.name || p.product_name} — ${err.message}`); }
      await sleep(1200);
    }
    setProgress(`Corbeille : ${ok} produits, ${ko} erreurs.`);
    await refreshExisting();
    setBusy(false);
  };

  // Test : 5 produits de catégories différentes, avec prix
  const testItems = () => {
    const seen = new Set();
    return toCreate.filter((i) => i.price != null && !seen.has(i.categoryId) && seen.add(i.categoryId)).slice(0, 5);
  };

  const box = { background: 'var(--card-bg, #fff)', borderRadius: 12, padding: 20, marginBottom: 16, boxShadow: '0 1px 3px rgba(0,0,0,.08)' };
  const btn = (bg) => ({ background: bg, color: '#fff', border: 0, borderRadius: 8, padding: '12px 18px', fontSize: 15, fontWeight: 600, cursor: 'pointer', marginRight: 10, marginBottom: 8, opacity: busy ? 0.5 : 1 });

  return (
    <div style={{ padding: 24, maxWidth: 1000 }}>
      <h1 style={{ marginTop: 0 }}>Importer le catalogue MaxiStore</h1>

      <div style={box}>
        <h3 style={{ marginTop: 0 }}>1. Choisir le dossier « Import-Site » (sur le Bureau)</h3>
        <input type="file" webkitdirectory="" multiple onChange={onFolder} disabled={busy} />
        {catalogue && (
          <p style={{ marginBottom: 0 }}>
            <b>{catalogue.length}</b> produits dans le dossier ·
            {' '}<b>{catalogue.filter((i) => i.price != null).length}</b> avec prix ·
            {' '}<b>{toCreate.length}</b> pas encore sur le site
          </p>
        )}
      </div>

      {catalogue && existing && (
        <>
          <div style={box}>
            <h3 style={{ marginTop: 0 }}>2. Ajouter les produits</h3>
            <p style={{ marginTop: 0 }}>
              Entrepôt du stock :{' '}
              {warehouses.length ? (
                <select value={warehouseId ?? ''} onChange={(e) => setWarehouseId(Number(e.target.value))} disabled={busy}>
                  {warehouses.map((w) => {
                    const id = w.id ?? w.warehouse_id;
                    const nm = typeof (w.name ?? w.warehouse_name) === 'object' ? ((w.name ?? w.warehouse_name).fr || (w.name ?? w.warehouse_name).ar) : (w.name ?? w.warehouse_name);
                    return <option key={id} value={id}>{nm || `Entrepôt ${id}`} (n° {id})</option>;
                  })}
                </select>
              ) : <b style={{ color: '#c0392b' }}>aucun entrepôt sur le site : en créer un dans Inventaire → Entrepôts</b>}
            </p>
            <button style={btn('#1f5fbf')} disabled={busy || !toCreate.length || !warehouseId} onClick={() => createItems(testItems())}>
              Tester sur 5 produits
            </button>
            <button style={btn('#0a7d3b')} disabled={busy || !toCreate.length || !warehouseId} onClick={() => {
              if (window.confirm(`Ajouter ${toCreate.length} produits au site ?`)) createItems(toCreate);
            }}>
              Ajouter tout ({toCreate.length})
            </button>
            {busy && <button style={{ ...btn('#888'), opacity: 1 }} onClick={() => { stopRef.current = true; }}>Arrêter</button>}
          </div>

          <div style={box}>
            <h3 style={{ marginTop: 0 }}>3. Enlever les anciens produits</h3>
            <p style={{ marginTop: 0 }}><b>{oldProducts.length}</b> anciens produits (pas faits par nous). Ils vont à la Corbeille, restaurables.</p>
            <button style={btn('#c0392b')} disabled={busy || !oldProducts.length} onClick={trashOld}>
              Mettre les anciens à la corbeille ({oldProducts.length})
            </button>
          </div>

          {photoSkus.length > 0 && (
            <div style={box}>
              <h3 style={{ marginTop: 0 }}>4. Remplacer les photos et fiches refaites</h3>
              <p style={{ marginTop: 0 }}><b>{toRephoto.length}</b> produits du site ont une nouvelle photo (de face, plus propre).</p>
              <button style={btn('#7b3fbf')} disabled={busy || !toRephoto.length} onClick={updatePhotos}>
                Remplacer les photos ({toRephoto.length})
              </button>
            </div>
          )}
          {(maj || majPlan.some((e) => e.move)) && (
            <div style={box}>
              <h3 style={{ marginTop: 0 }}>5. Mettre à jour les prix et le stock</h3>
              <p style={{ marginTop: 0 }}>
                {maj?.source && <>Source : {maj.source}<br /></>}
                <b>{majPlan.filter((e) => e.price != null).length}</b> nouveaux prix ·
                {' '}<b>{majPlan.filter((e) => e.stock != null).length}</b> stocks à corriger ·
                {' '}<b>{majPlan.filter((e) => e.move).length}</b> stocks à déplacer vers le dépôt n° {MAIN_WH}
              </p>
              <button style={btn('#b7791f')} disabled={busy || !majPlan.length} onClick={applyMaj}>
                Mettre à jour ({majPlan.length})
              </button>
            </div>
          )}
        </>
      )}

      {progress && <p style={{ fontWeight: 600 }}>{progress}</p>}

      {log.length > 0 && (
        <div style={{ ...box, maxHeight: 420, overflow: 'auto', fontFamily: 'Consolas, monospace', fontSize: 13 }}>
          {log.map((l, i) => <div key={i}>{l}</div>)}
        </div>
      )}
    </div>
  );
}
