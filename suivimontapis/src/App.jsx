import { useEffect, useMemo, useState } from 'react';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL || 'https://qmflsdfkhlsmaezheoth.supabase.co';
const SUPABASE_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY || '';
const TRACK_URL = SUPABASE_URL + '/functions/v1/customer-track';

function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Africa/Algiers', day: '2-digit', month: 'long', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  }).format(date);
}

function statusTone(code) {
  if (Number(code) >= 4) return 'done';
  if (Number(code) === 3) return 'returned';
  if (Number(code) === 2) return 'workshop';
  return 'created';
}

function OrderCard({ order }) {
  const tags = Array.isArray(order.tags) ? order.tags : [];
  return (
    <article className="order">
      <div className="order-head">
        <div>
          <div className="eyebrow">SUIVI DE COMMANDE</div>
          <h2>{order.order_code || 'Commande'}</h2>
        </div>
        <span className={'status '+statusTone(order.status_code)}>{order.status || 'En cours'}</span>
      </div>

      <section className="info-grid" aria-label="Informations de la commande">
        <div className="info"><span>Nom du client</span><strong>{order.client_name || '—'}</strong></div>
        <div className="info"><span>Téléphone</span><strong>{order.phone || '—'}</strong></div>
        {order.phone2 && <div className="info"><span>Deuxième téléphone</span><strong>{order.phone2}</strong></div>}
        <div className="info"><span>Date de création</span><strong>{formatDate(order.created_at)}</strong></div>
        {order.rug_description && <div className="info description"><span>Description</span><strong>{order.rug_description}</strong></div>}
      </section>

      <div className="section-heading">
        <div><h3>Détail des Tags</h3><p>{tags.length} Tag{tags.length === 1 ? '' : 's'} dans cette commande</p></div>
      </div>
      {tags.length ? (
        <div className="tag-list">
          {tags.map((tag, index) => (
            <div className="tag-row" key={String(tag.tag_number ?? index)+'-'+index}>
              <div className="tag-number"><span>N° TAG</span><strong>{tag.tag_number ? 'Tag '+tag.tag_number : 'Tag'}</strong></div>
              <div className="tag-model"><span>Modèle / information</span><strong>{tag.model || order.rug_description || '—'}</strong></div>
              <div className="tag-status"><span>État actuel</span><strong className={'status-text '+statusTone(tag.status_code)}>{tag.status || 'En cours'}</strong></div>
              <div className="tag-date"><span>Dernière mise à jour</span><strong>{formatDate(tag.updated_at)}</strong></div>
            </div>
          ))}
        </div>
      ) : <div className="empty-tags">Aucun détail de Tag n’est encore disponible pour cette commande.</div>}

      <footer className="order-foot">
        <span>Dernière mise à jour de la commande</span>
        <strong>{formatDate(order.updated_at)}</strong>
      </footer>
    </article>
  );
}

export default function App() {
  const token = useMemo(() => {
    const match = window.location.pathname.match(/^\/t\/([^/]+)/);
    return match ? decodeURIComponent(match[1]) : '';
  }, []);
  const [phone, setPhone] = useState('');
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(Boolean(token));
  const [error, setError] = useState('');
  const [searched, setSearched] = useState(Boolean(token));

  async function lookup(payload) {
    setLoading(true);
    setError('');
    setOrders([]);
    setSearched(true);
    try {
      const response = await fetch(TRACK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(SUPABASE_KEY ? { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY } : {}) },
        body: JSON.stringify(payload)
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.message || 'Impossible de récupérer le suivi.');
      setOrders(Array.isArray(result.orders) ? result.orders : []);
      if (!result.orders?.length) setError('Aucune commande trouvée avec ces informations.');
    } catch (err) {
      setError(err?.message || 'Une erreur est survenue. Réessayez.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (token) lookup({ token });
  }, [token]);

  function submit(event) {
    event.preventDefault();
    if (!phone.trim()) return;
    lookup({ phone: phone.trim() });
  }

  return (
    <main className="page">
      <header className="brand">
        <div className="brand-mark">A</div>
        <div><strong>AFRICHA SHOP</strong><span>Votre suivi de commande</span></div>
      </header>

      {!token && (
        <section className="search-panel">
          <div className="eyebrow">SUIVI CLIENT</div>
          <h1>Suivez votre commande</h1>
          <p>Entrez le numéro de téléphone communiqué lors de la création de votre commande.</p>
          <form onSubmit={submit}>
            <label htmlFor="phone">Numéro de téléphone</label>
            <div className="search-line">
              <input id="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="Ex. 0550 00 00 00" value={phone} onChange={e=>setPhone(e.target.value)} />
              <button type="submit" disabled={loading || !phone.trim()}>{loading ? 'Recherche…' : 'Rechercher'}</button>
            </div>
          </form>
        </section>
      )}

      {token && <div className="intro"><div className="eyebrow">AFRICHA SHOP</div><h1>Votre suivi de commande</h1><p>Consultez les informations de votre commande et l’avancement de chaque Tag.</p></div>}

      {loading && <div className="loading"><span className="spinner" />Chargement du suivi…</div>}
      {error && !loading && <div className="message error">{error}</div>}
      {orders.map((order,index)=><OrderCard key={order.order_code || index} order={order} />)}
      {searched && !loading && !error && !orders.length && <div className="message">Aucune commande à afficher.</div>}

      <footer className="site-footer">Africha Shop · Suivi sécurisé des commandes</footer>
    </main>
  );
}
