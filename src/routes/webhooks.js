const router = require('express').Router();
const { db } = require('../db/database');

function agoraBrasilia() {
  return new Date().toLocaleString('sv-SE', { timeZone: 'America/Sao_Paulo' }).replace('T', ' ');
}
function dataBrasilia() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
}

function logWebhook(plataforma, resumo, status = 'ok') {
  try {
    db.prepare('INSERT INTO webhook_logs (plataforma, status, payload_resumo, criado_em) VALUES (?,?,?,?)')
      .run(plataforma, status, resumo, agoraBrasilia());
    db.prepare(`DELETE FROM webhook_logs WHERE plataforma=? AND id NOT IN (
      SELECT id FROM webhook_logs WHERE plataforma=? ORDER BY id DESC LIMIT 100
    )`).run(plataforma, plataforma);
  } catch(e) { console.error('Log webhook:', e.message); }
}

// ── Log COMPLETO do payload para diagnóstico ──
function logPayloadCompleto(plataforma, evento, statusProc, resumo, transactionId, valorExtraido, produtoNome, produtoMapeado, payloadCompleto) {
  try {
    db.prepare(`
      INSERT INTO webhook_payloads (plataforma, evento, status_processamento, resumo, transaction_id, valor_extraido, produto_nome, produto_mapeado, payload_completo, data_evento, criado_em)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      plataforma, evento, statusProc, resumo,
      transactionId || null, valorExtraido || 0,
      produtoNome || null, produtoMapeado ? 1 : 0,
      typeof payloadCompleto === 'string' ? payloadCompleto : JSON.stringify(payloadCompleto),
      dataBrasilia(), agoraBrasilia()
    );
  } catch(e) { console.error('Log payload:', e.message); }
}

// ── resolverVinculo v2: consulta aliases PRIMEIRO, depois cod_*, depois nome ──
function resolverVinculo(plataforma, codigoPlano, codigoProduto) {
  const codigos = [codigoPlano, codigoProduto].filter(Boolean).map(c => String(c).trim());
  if (!codigos.length) return { plano_id: null, oferta_id: null, categoria_id: null };

  // 1. Busca na tabela de aliases (prioridade máxima)
  for (const cod of codigos) {
    const alias = db.prepare(`
      SELECT a.plano_id, a.oferta_id
      FROM produto_aliases a
      WHERE a.alias=? AND (a.plataforma=? OR a.plataforma='todas')
      ORDER BY CASE WHEN a.plataforma=? THEN 0 ELSE 1 END
      LIMIT 1
    `).get(cod, plataforma, plataforma);

    if (alias) {
      if (alias.plano_id) {
        const plano = db.prepare(`
          SELECT p.id as plano_id, p.oferta_id, o.categoria_id
          FROM planos p JOIN ofertas o ON p.oferta_id = o.id
          WHERE p.id=? AND p.ativo=1 LIMIT 1
        `).get(alias.plano_id);
        if (plano) return { plano_id: plano.plano_id, oferta_id: plano.oferta_id, categoria_id: plano.categoria_id };
      }
      if (alias.oferta_id) {
        const oferta = db.prepare('SELECT id, categoria_id FROM ofertas WHERE id=? AND ativo=1 LIMIT 1').get(alias.oferta_id);
        if (oferta) return { plano_id: null, oferta_id: oferta.id, categoria_id: oferta.categoria_id };
      }
    }
  }

  // 2. Fallback: busca nos campos cod_kiwify/cod_ticto/cod_lastlink
  const campo = plataforma === 'kiwify' ? 'cod_kiwify'
              : plataforma === 'ticto'  ? 'cod_ticto'
              : plataforma === 'lastlink' ? 'cod_lastlink' : null;

  if (campo) {
    for (const cod of codigos) {
      const plano = db.prepare(`
        SELECT p.id as plano_id, p.oferta_id, o.categoria_id
        FROM planos p JOIN ofertas o ON p.oferta_id = o.id
        WHERE p.${campo}=? AND p.ativo=1 LIMIT 1
      `).get(cod);
      if (plano) return { plano_id: plano.plano_id, oferta_id: plano.oferta_id, categoria_id: plano.categoria_id };

      const oferta = db.prepare(`SELECT id, categoria_id FROM ofertas WHERE ${campo}=? AND ativo=1 LIMIT 1`).get(cod);
      if (oferta) return { plano_id: null, oferta_id: oferta.id, categoria_id: oferta.categoria_id };
    }
  }

  // 3. Fallback pelo nome cadastrado
  for (const cod of codigos) {
    const planoNome = db.prepare(`
      SELECT p.id as plano_id, p.oferta_id, o.categoria_id
      FROM planos p JOIN ofertas o ON p.oferta_id = o.id
      WHERE p.nome=? AND p.ativo=1 LIMIT 1
    `).get(cod);
    if (planoNome) return { plano_id: planoNome.plano_id, oferta_id: planoNome.oferta_id, categoria_id: planoNome.categoria_id };

    const ofertaNome = db.prepare('SELECT id, categoria_id FROM ofertas WHERE nome=? AND ativo=1 LIMIT 1').get(cod);
    if (ofertaNome) return { plano_id: null, oferta_id: ofertaNome.id, categoria_id: ofertaNome.categoria_id };
  }

  return { plano_id: null, oferta_id: null, categoria_id: null };
}

// ── Registra produto na fila de pendentes ──
function registrarProdutoPendente(plataforma, nomeExterno, codigoExterno, valorBruto) {
  if (!nomeExterno) return;
  try {
    const existente = db.prepare(
      'SELECT id, resolvido FROM produtos_pendentes WHERE plataforma=? AND nome_externo=? LIMIT 1'
    ).get(plataforma, nomeExterno);

    if (existente) {
      if (existente.resolvido) return;
      db.prepare(`
        UPDATE produtos_pendentes
        SET qtd_ocorrencias = qtd_ocorrencias + 1,
            valor_acumulado = valor_acumulado + ?,
            codigo_externo = COALESCE(codigo_externo, ?),
            atualizado_em = datetime('now')
        WHERE id=?
      `).run(valorBruto || 0, codigoExterno, existente.id);
    } else {
      db.prepare(`
        INSERT INTO produtos_pendentes (plataforma, nome_externo, codigo_externo, qtd_ocorrencias, valor_acumulado)
        VALUES (?,?,?,1,?)
      `).run(plataforma, nomeExterno, codigoExterno, valorBruto || 0);
    }
  } catch(e) { console.error('Registrar produto pendente:', e.message); }
}

// ── Deduplicação ──
function vendaJaExiste(plataforma, transactionId) {
  if (!transactionId) return false;
  const row = db.prepare(
    'SELECT id, status FROM vendas WHERE plataforma=? AND transaction_id=? LIMIT 1'
  ).get(plataforma, transactionId);
  return row || false;
}

// ── Registra evento de auditoria ──
function registrarEvento(vendaId, statusAnterior, statusNovo, origem, payload) {
  try {
    db.prepare(`
      INSERT INTO venda_eventos (venda_id, status_anterior, status_novo, origem, payload_raw, criado_em)
      VALUES (?,?,?,?,?,?)
    `).run(vendaId, statusAnterior, statusNovo, origem, payload ? JSON.stringify(payload) : null, agoraBrasilia());
  } catch(e) { console.error('Registrar evento:', e.message); }
}

function salvarVenda(dados) {
  const result = db.prepare(`
    INSERT INTO vendas (
      plataforma, evento, oferta_id, plano_id, categoria_id,
      codigo_externo, nome_externo, transaction_id,
      valor_bruto, valor_liquido, metodo_pagamento, status,
      utm_source, utm_medium, utm_campaign, utm_content, src,
      comprador_nome, comprador_email, comprador_fone,
      afiliado_nome, afiliado_email, afiliado_codigo,
      vendedor_nome, vendedor_email, vendedor_codigo,
      payload_raw, data_venda, criado_em
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    dados.plataforma, dados.evento,
    dados.oferta_id || null, dados.plano_id || null, dados.categoria_id || null,
    dados.codigo_externo || null, dados.nome_externo || null, dados.transaction_id || null,
    dados.valor_bruto || 0, dados.valor_liquido || 0,
    dados.metodo_pagamento || null, dados.status || 'aprovado',
    dados.utm_source || null, dados.utm_medium || null,
    dados.utm_campaign || null, dados.utm_content || null, dados.src || null,
    dados.comprador_nome || null, dados.comprador_email || null, dados.comprador_fone || null,
    dados.afiliado_nome || null, dados.afiliado_email || null, dados.afiliado_codigo || null,
    dados.vendedor_nome || null, dados.vendedor_email || null, dados.vendedor_codigo || null,
    dados.payload_raw || null,
    dados.data_venda || dataBrasilia(),
    agoraBrasilia()
  );

  if (result.lastInsertRowid) {
    registrarEvento(result.lastInsertRowid, null, dados.status || 'aprovado', 'webhook', null);
  }

  if (!dados.oferta_id && !dados.plano_id && dados.nome_externo) {
    registrarProdutoPendente(dados.plataforma, dados.nome_externo, dados.codigo_externo, dados.valor_bruto);
  }

  return result;
}

// ── Processa reembolso (busca por transaction_id OU codigo_externo como fallback) ──
function processarReembolso(plataforma, transactionId, payload, codigoExternoFallback) {
  // Lista de ids para procurar (em ordem de prioridade)
  const ids = [transactionId, codigoExternoFallback].filter(Boolean).map(String);
  if (!ids.length) return { alterado: false, motivo: 'sem transaction_id' };

  let venda = null;
  let matchBy = null;

  // 1. Tenta por transaction_id
  for (const id of ids) {
    venda = db.prepare(
      'SELECT id, status FROM vendas WHERE plataforma=? AND transaction_id=? AND status=? LIMIT 1'
    ).get(plataforma, id, 'aprovado');
    if (venda) { matchBy = 'transaction_id='+id; break; }
  }

  // 2. Fallback: busca por codigo_externo (vendas importadas via CSV)
  if (!venda) {
    for (const id of ids) {
      venda = db.prepare(
        'SELECT id, status FROM vendas WHERE plataforma=? AND codigo_externo=? AND status=? LIMIT 1'
      ).get(plataforma, id, 'aprovado');
      if (venda) { matchBy = 'codigo_externo='+id; break; }
    }
  }

  if (!venda) {
    // Verifica se já foi reembolsada
    for (const id of ids) {
      const jaReemb = db.prepare(
        'SELECT id FROM vendas WHERE plataforma=? AND (transaction_id=? OR codigo_externo=?) AND status=? LIMIT 1'
      ).get(plataforma, id, id, 'reembolsado');
      if (jaReemb) return { alterado: false, motivo: 'ja_reembolsado' };
    }
    return { alterado: false, motivo: 'venda_nao_encontrada' };
  }

  db.prepare('UPDATE vendas SET status=? WHERE id=?').run('reembolsado', venda.id);
  registrarEvento(venda.id, 'aprovado', 'reembolsado', 'webhook', payload);

  return { alterado: true, venda_id: venda.id, match: matchBy };
}

// ══════════════════════════════════════════════
// KIWIFY
// ══════════════════════════════════════════════
router.post('/kiwify', (req, res) => {
  try {
    const body  = req.body;
    const order = body.order || body;
    const evento = order.webhook_event_type || body.event || body.webhook_event || 'unknown';

    const transactionId = order.order_id || order.id || body.order_id || null;
    // order_ref é o "ID da venda" curto (ex: "McesFJZ") — aparece no CSV da Kiwify
    const orderRef = order.order_ref || body.order_ref || null;
    const nomeProduto = order.Product?.product_name || order.product?.name || order.product_name || null;
    const produtoId   = order.Product?.product_id   || order.product?.id   || null;

    // ── Eventos de REEMBOLSO ──
    const eventosReembolso = [
      'order_refunded', 'order.refunded', 'refund_requested',
      'refund.completed', 'reembolso', 'order_chargedback',
      'order.chargedback', 'chargeback'
    ];
    if (eventosReembolso.includes(evento)) {
      // Passa order_ref como fallback para matchar vendas importadas via CSV
      const resultado = processarReembolso('kiwify', transactionId, body, orderRef);
      const resumo = `Reembolso: ${nomeProduto || 'produto'} txn=${transactionId} ref=${orderRef} → ${resultado.alterado ? 'OK ('+resultado.match+')' : resultado.motivo}`;
      logWebhook('kiwify', resumo, resultado.alterado ? 'ok' : 'ignorado');
      logPayloadCompleto('kiwify', evento, 'reembolso', resumo, transactionId, 0, nomeProduto, false, body);
      return res.json({ ok: true, reembolso: true, ...resultado });
    }

    // ── Eventos de VENDA válidos ──
    const eventosValidos = ['order_approved','order_complete','order.approved','compra_aprovada'];
    if (!eventosValidos.includes(evento)) {
      logWebhook('kiwify', 'Ignorado: evento=' + evento, 'ignorado');
      logPayloadCompleto('kiwify', evento, 'ignorado', 'Evento não reconhecido: ' + evento, transactionId, 0, nomeProduto, false, body);
      return res.json({ ok: true, ignorado: true });
    }

    // ── Deduplicação ──
    if (transactionId) {
      const existente = vendaJaExiste('kiwify', transactionId);
      if (existente) {
        const resumo = `Duplicado: ${nomeProduto || 'produto'} txn=${transactionId}`;
        logWebhook('kiwify', resumo, 'ignorado');
        logPayloadCompleto('kiwify', evento, 'duplicado', resumo, transactionId, 0, nomeProduto, false, body);
        return res.json({ ok: true, duplicado: true, transaction_id: transactionId });
      }
    }

    const vinculo = resolverVinculo('kiwify', nomeProduto, produtoId);

    const comms = order.Commissions || {};
    let valorBruto = 0;
    let valorLiq = 0;
    let fonteValor = 'nenhum';
    if (typeof comms.my_commission === 'number' && comms.my_commission > 0) {
      valorBruto = comms.my_commission / 100;
      valorLiq = comms.my_commission / 100;
      fonteValor = 'my_commission';
    } else if (typeof comms.charge_amount === 'number' && comms.charge_amount > 0) {
      valorBruto = comms.charge_amount / 100;
      valorLiq = comms.charge_amount / 100;
      fonteValor = 'charge_amount (AVISO: pode estar inflado)';
      console.warn(`[KIWIFY] my_commission ausente txn=${transactionId}, usando charge_amount=${comms.charge_amount}`);
    }

    const metodo    = (order.payment_method || '').toLowerCase();
    const metodoPag = metodo.includes('credit') || metodo.includes('card') ? 'cartao'
                    : metodo === 'pix' ? 'pix'
                    : metodo.includes('boleto') ? 'boleto' : metodo || null;

    const track = order.TrackingParameters || {};
    const commStores  = order.Commissions?.commissioned_stores || [];
    const afiliadoRec = commStores.find(s => s.type === 'affiliate');

    salvarVenda({
      plataforma: 'kiwify', evento,
      ...vinculo,
      transaction_id:   transactionId,
      codigo_externo:   orderRef || produtoId,  // salva order_ref (igual ao CSV) para match futuro
      nome_externo:     nomeProduto,
      valor_bruto:      valorBruto,
      valor_liquido:    valorLiq,
      metodo_pagamento: metodoPag,
      utm_source:   track.utm_source   || null,
      utm_medium:   track.utm_medium   || null,
      utm_campaign: track.utm_campaign || null,
      utm_content:  track.utm_content  || null,
      src:          track.src          || null,
      comprador_nome:  order.Customer?.full_name || order.Customer?.first_name || null,
      comprador_email: order.Customer?.email  || null,
      comprador_fone:  order.Customer?.mobile || null,
      afiliado_nome: afiliadoRec?.custom_name || null,
      afiliado_email: afiliadoRec?.email || null,
      afiliado_codigo: null,
      vendedor_nome: null, vendedor_email: null, vendedor_codigo: null,
      payload_raw: JSON.stringify(body),
    });

    const resumo = `${nomeProduto || 'produto'} — R$${valorBruto.toFixed(2)} (${fonteValor}) txn=${transactionId} mapeado=${!!vinculo.oferta_id}`;
    logWebhook('kiwify', resumo);
    logPayloadCompleto('kiwify', evento, 'ok', resumo, transactionId, valorBruto, nomeProduto, !!vinculo.oferta_id, body);
    res.json({ ok: true, plataforma: 'kiwify', transaction_id: transactionId });

  } catch(e) {
    if (e.message && e.message.includes('UNIQUE constraint failed')) {
      logWebhook('kiwify', 'Duplicado (constraint)', 'ignorado');
      logPayloadCompleto('kiwify', 'unknown', 'duplicado', 'UNIQUE constraint', null, 0, null, false, req.body);
      return res.json({ ok: true, duplicado: true });
    }
    console.error('Webhook Kiwify:', e.message, e.stack);
    logWebhook('kiwify', 'Erro: ' + e.message, 'erro');
    logPayloadCompleto('kiwify', 'unknown', 'erro', e.message, null, 0, null, false, req.body);
    res.status(500).json({ erro: 'Erro interno' });
  }
});

// ══════════════════════════════════════════════
// TICTO
// ══════════════════════════════════════════════
router.post('/ticto', (req, res) => {
  try {
    const body    = req.body;
    const version = String(body.version || '1.0').trim();

    // v2: aceita "2.0", "2", "v2", "v2.0" etc
    const isV2 = version === '2.0' || version === '2' || version.startsWith('2.');

    if (isV2) {
      const item       = body.item       || {};
      const order      = body.order      || {};
      const tracking   = body.tracking   || {};
      const customer   = body.customer   || {};
      const affiliates = body.affiliates || [];

      // FIX: Ticto v2 usa order.transaction_hash / order.hash / order.id — não usa transaction_id direto
      const transactionId = body.transaction_id
                         || order.transaction_hash
                         || body.transaction?.hash
                         || order.hash
                         || (order.id ? String(order.id) : null)
                         || order.order_id
                         || body.order_id
                         || body.id
                         || null;
      const offerCode = item.offer_code ? String(item.offer_code).trim() : null;
      const productId = item.product_id ? String(item.product_id).trim() : null;
      const prodNome  = item.product_name || null;

      const statusTicto = (body.status || '').toLowerCase();

      // ── Eventos de REEMBOLSO ──
      if (['refunded','chargedback','canceled','refund','chargeback'].includes(statusTicto)) {
        // Fallback: tenta pelo order.hash (ex: TOC5FA5120604Z1H84OP) também
        const orderHashFallback = order.hash || null;
        const resultado = processarReembolso('ticto', transactionId, body, orderHashFallback);
        // Reembolsar bumps associados também
        const bumpsReembolsados = [];
        const bumpsRefund = body.bumps || [];
        for (const bump of bumpsRefund) {
          const bumpTxnId = transactionId ? `${transactionId}_bump_${bump.offer_id || bump.product_id || 0}` : null;
          if (bumpTxnId) {
            const r = processarReembolso('ticto', bumpTxnId, bump);
            if (r.alterado) bumpsReembolsados.push(bump.product_name);
          }
        }
        const resumo = `${statusTicto}: ${prodNome || 'produto'} txn=${transactionId} hash=${orderHashFallback} → ${resultado.alterado ? 'OK ('+resultado.match+')' : resultado.motivo}${bumpsReembolsados.length ? ` + ${bumpsReembolsados.length} bumps` : ''}`;
        logWebhook('ticto', resumo, resultado.alterado ? 'ok' : 'ignorado');
        logPayloadCompleto('ticto', statusTicto, 'reembolso', resumo, transactionId, 0, prodNome, false, body);
        return res.json({ ok: true, reembolso: true, ...resultado, bumps_reembolsados: bumpsReembolsados.length });
      }

      // ── Eventos de VENDA válidos: aceita mais variações ──
      const statusVenda = ['authorized','approved','paid','completed','complete'];
      if (!statusVenda.includes(statusTicto)) {
        const resumo = 'Ignorado: status=' + body.status;
        logWebhook('ticto', resumo, 'ignorado');
        logPayloadCompleto('ticto', statusTicto, 'ignorado', resumo, transactionId, 0, prodNome, false, body);
        return res.json({ ok: true, ignorado: true });
      }

      // ── Deduplicação ──
      if (transactionId) {
        const existente = vendaJaExiste('ticto', transactionId);
        if (existente) {
          const resumo = `Duplicado: ${prodNome || 'produto'} txn=${transactionId}`;
          logWebhook('ticto', resumo, 'ignorado');
          logPayloadCompleto('ticto', statusTicto, 'duplicado', resumo, transactionId, 0, prodNome, false, body);
          return res.json({ ok: true, duplicado: true, transaction_id: transactionId });
        }
      }

      const vinculo = resolverVinculo('ticto', offerCode, productId);

      const metodo    = (body.payment_method || '').toLowerCase();
      const metodoPag = metodo.includes('credit') ? 'cartao'
                      : metodo === 'pix' ? 'pix'
                      : metodo.includes('bank') || metodo.includes('boleto') ? 'boleto'
                      : metodo || null;

      // ── Extração de valor com log da fonte usada ──
      let valorBruto = 0;
      let valorLiq = 0;
      let fonteValor = 'nenhum';

      if (typeof body.producer?.amount === 'number' && body.producer.amount > 0) {
        valorBruto = body.producer.amount / 100;
        valorLiq = body.producer.amount / 100;
        fonteValor = 'producer.amount';
      } else if (body.owner_commissions?.[0]?.commission_amount) {
        valorBruto = body.owner_commissions[0].commission_amount / 100;
        valorLiq = body.owner_commissions[0].commission_amount / 100;
        fonteValor = 'owner_commissions[0].commission_amount';
      } else if (typeof body.producer?.amount === 'number' && body.producer.amount === 0) {
        // producer.amount existe mas é 0 — pode ser venda sem comissão ou erro
        fonteValor = 'producer.amount=0 (sem comissão?)';
        console.warn(`[TICTO] producer.amount=0 para txn=${transactionId}`);
      }

      // Fallback: tenta outros campos de valor
      if (valorBruto === 0) {
        if (order.paid_amount && order.paid_amount > 0) {
          valorBruto = order.paid_amount / 100;
          valorLiq = order.paid_amount / 100;
          fonteValor = 'order.paid_amount (AVISO: valor cheio, não comissão)';
          console.warn(`[TICTO] Usando paid_amount=${order.paid_amount} para txn=${transactionId}`);
        } else if (item.price && item.price > 0) {
          valorBruto = item.price / 100;
          valorLiq = item.price / 100;
          fonteValor = 'item.price (AVISO: preço do item)';
        } else if (body.amount && body.amount > 0) {
          valorBruto = body.amount / 100;
          valorLiq = body.amount / 100;
          fonteValor = 'body.amount';
        }
      }

      salvarVenda({
        plataforma: 'ticto', evento: 'authorized_v2',
        ...vinculo,
        transaction_id:   transactionId,
        codigo_externo:   order.hash || transactionId || offerCode || productId,  // salva order.hash como fallback
        nome_externo:     prodNome,
        valor_bruto:      valorBruto,
        valor_liquido:    valorLiq,
        metodo_pagamento: metodoPag,
        utm_source:   tracking.utm_source   !== 'Nao Informado' && tracking.utm_source   !== 'Não Informado' ? tracking.utm_source   : null,
        utm_medium:   tracking.utm_medium   !== 'Nao Informado' && tracking.utm_medium   !== 'Não Informado' ? tracking.utm_medium   : null,
        utm_campaign: tracking.utm_campaign !== 'Nao Informado' && tracking.utm_campaign !== 'Não Informado' ? tracking.utm_campaign : null,
        utm_content:  tracking.utm_content  !== 'Nao Informado' && tracking.utm_content  !== 'Não Informado' ? tracking.utm_content  : null,
        src:          tracking.src          !== 'Nao Informado' && tracking.src          !== 'Não Informado' ? tracking.src          : null,
        comprador_nome:  customer.name  || null,
        comprador_email: customer.email || null,
        comprador_fone:  customer.phone ? (customer.phone.ddd + customer.phone.number) : null,
        afiliado_nome:   affiliates[0]?.name  || null,
        afiliado_email:  affiliates[0]?.email || null,
        afiliado_codigo: affiliates[0]?.id ? String(affiliates[0].id) : null,
        vendedor_nome: null, vendedor_email: null, vendedor_codigo: null,
        payload_raw: JSON.stringify(body),
      });

      const resumo = `${prodNome || 'produto'} — R$${valorBruto.toFixed(2)} (${fonteValor}) txn=${transactionId} mapeado=${!!vinculo.oferta_id}`;
      logWebhook('ticto', resumo);
      logPayloadCompleto('ticto', statusTicto, 'ok', resumo, transactionId, valorBruto, prodNome, !!vinculo.oferta_id, body);

      // ── Processar ORDER BUMPS da Ticto (array bumps no payload) ──
      const bumps = body.bumps || [];
      let bumpsProcessados = 0;
      for (const bump of bumps) {
        try {
          const bumpNome = bump.product_name || bump.offer_name || null;
          const bumpOfferCode = bump.offer_code ? String(bump.offer_code).trim() : null;
          const bumpProductId = bump.product_id ? String(bump.product_id).trim() : null;
          const bumpTxnId = transactionId ? `${transactionId}_bump_${bump.offer_id || bump.product_id || bumpsProcessados}` : null;

          // Deduplicação do bump
          if (bumpTxnId && vendaJaExiste('ticto', bumpTxnId)) {
            logPayloadCompleto('ticto', 'bump', 'duplicado', `Bump duplicado: ${bumpNome} txn=${bumpTxnId}`, bumpTxnId, 0, bumpNome, false, bump);
            continue;
          }

          const bumpVinculo = resolverVinculo('ticto', bumpOfferCode || bumpNome, bumpProductId);

          // Valor do bump: tenta commission do producer, senão usa offer_price
          let bumpValor = 0;
          let bumpFonte = 'nenhum';
          if (bump.producer_amount && bump.producer_amount > 0) {
            bumpValor = bump.producer_amount / 100;
            bumpFonte = 'bump.producer_amount';
          } else if (bump.commission_amount && bump.commission_amount > 0) {
            bumpValor = bump.commission_amount / 100;
            bumpFonte = 'bump.commission_amount';
          } else if (bump.offer_price && bump.offer_price > 0) {
            bumpValor = bump.offer_price / 100;
            bumpFonte = 'bump.offer_price (preço cheio, não comissão)';
          }

          salvarVenda({
            plataforma: 'ticto', evento: 'bump_v2',
            ...bumpVinculo,
            transaction_id:   bumpTxnId,
            codigo_externo:   bumpOfferCode || bumpProductId,
            nome_externo:     bumpNome,
            valor_bruto:      bumpValor,
            valor_liquido:    bumpValor,
            metodo_pagamento: metodoPag,
            utm_source:   tracking.utm_source   !== 'Nao Informado' && tracking.utm_source   !== 'Não Informado' ? tracking.utm_source   : null,
            utm_medium:   tracking.utm_medium   !== 'Nao Informado' && tracking.utm_medium   !== 'Não Informado' ? tracking.utm_medium   : null,
            utm_campaign: tracking.utm_campaign !== 'Nao Informado' && tracking.utm_campaign !== 'Não Informado' ? tracking.utm_campaign : null,
            utm_content:  tracking.utm_content  !== 'Nao Informado' && tracking.utm_content  !== 'Não Informado' ? tracking.utm_content  : null,
            src:          tracking.src          !== 'Nao Informado' && tracking.src          !== 'Não Informado' ? tracking.src          : null,
            comprador_nome:  customer.name  || null,
            comprador_email: customer.email || null,
            comprador_fone:  customer.phone ? (customer.phone.ddd + customer.phone.number) : null,
            afiliado_nome:   affiliates[0]?.name  || null,
            afiliado_email:  affiliates[0]?.email || null,
            afiliado_codigo: affiliates[0]?.id ? String(affiliates[0].id) : null,
            vendedor_nome: null, vendedor_email: null, vendedor_codigo: null,
            payload_raw: JSON.stringify(bump),
          });

          const bumpResumo = `BUMP: ${bumpNome} — R$${bumpValor.toFixed(2)} (${bumpFonte}) parent_txn=${transactionId} mapeado=${!!bumpVinculo.oferta_id}`;
          logWebhook('ticto', bumpResumo);
          logPayloadCompleto('ticto', 'bump', 'ok', bumpResumo, bumpTxnId, bumpValor, bumpNome, !!bumpVinculo.oferta_id, bump);
          bumpsProcessados++;
        } catch(e) {
          console.error('Ticto bump erro:', e.message);
          logPayloadCompleto('ticto', 'bump', 'erro', `Erro bump: ${e.message}`, null, 0, bump?.product_name, false, bump);
        }
      }

      return res.json({ ok: true, plataforma: 'ticto', version, transaction_id: transactionId, bumps_processados: bumpsProcessados });

    } else {
      // ── v1 legado ──
      const tipo = body.tipo || body.event || body.type || 'unknown';

      const tiposReembolso = ['purchase.refunded','venda.reembolsada','order.refunded','PURCHASE_REFUNDED','refund'];
      if (tiposReembolso.some(e => e.toLowerCase() === tipo.toLowerCase())) {
        const v = body.venda || body.data || body;
        const txnId = v?.transaction_id || v?.order_id || v?.id || null;
        const resultado = processarReembolso('ticto', txnId, body);
        const resumo = `Reembolso v1: txn=${txnId} → ${resultado.alterado ? 'OK' : resultado.motivo}`;
        logWebhook('ticto', resumo, resultado.alterado ? 'ok' : 'ignorado');
        logPayloadCompleto('ticto', tipo, 'reembolso', resumo, txnId, 0, null, false, body);
        return res.json({ ok: true, reembolso: true, ...resultado });
      }

      const validos = ['purchase.approved','venda.aprovada','order.approved','PURCHASE_APPROVED'];
      if (!validos.some(e => e.toLowerCase() === tipo.toLowerCase())) {
        logPayloadCompleto('ticto', tipo, 'ignorado', 'Evento v1 não reconhecido: ' + tipo, null, 0, null, false, body);
        return res.json({ ok: true, ignorado: true });
      }

      const v          = body.venda || body.data || body;
      const prodCodigo = String(v?.produto_id || v?.product_id || '');
      const txnId      = v?.transaction_id || v?.order_id || v?.id || null;
      const vinculo    = resolverVinculo('ticto', null, prodCodigo);

      if (txnId) {
        const existente = vendaJaExiste('ticto', txnId);
        if (existente) {
          logPayloadCompleto('ticto', tipo, 'duplicado', 'Duplicado v1 txn=' + txnId, txnId, 0, null, false, body);
          return res.json({ ok: true, duplicado: true });
        }
      }

      const metodo    = (v?.forma_pagamento || '').toLowerCase();
      const metodoPag = metodo.includes('cart') ? 'cartao'
                      : metodo.includes('pix')   ? 'pix'
                      : metodo.includes('boleto') ? 'boleto' : metodo || null;

      const valorBruto = parseFloat(v?.valor || v?.amount || 0);

      salvarVenda({
        plataforma: 'ticto', evento: tipo,
        ...vinculo,
        transaction_id:   txnId,
        codigo_externo:   txnId || prodCodigo,
        nome_externo:     v?.produto_nome || null,
        valor_bruto:      valorBruto,
        valor_liquido:    parseFloat(v?.valor_liquido || v?.valor || 0),
        metodo_pagamento: metodoPag,
        utm_source: v?.utm_source || null, utm_medium: v?.utm_medium || null,
        utm_campaign: v?.utm_campaign || null, src: v?.src || null,
        comprador_nome:  v?.cliente?.nome  || v?.customer?.name  || null,
        comprador_email: v?.cliente?.email || v?.customer?.email || null,
        comprador_fone:  v?.cliente?.telefone || null,
        afiliado_nome: v?.afiliado?.nome || null, afiliado_email: v?.afiliado?.email || null,
        afiliado_codigo: null,
        vendedor_nome: null, vendedor_email: null, vendedor_codigo: null,
        payload_raw: JSON.stringify(body),
      });

      const resumo = `v1: ${v?.produto_nome || 'produto'} — R$${valorBruto.toFixed(2)}`;
      logWebhook('ticto', resumo);
      logPayloadCompleto('ticto', tipo, 'ok', resumo, txnId, valorBruto, v?.produto_nome, !!vinculo.oferta_id, body);
      return res.json({ ok: true, plataforma: 'ticto', version: '1.0' });
    }

  } catch(e) {
    if (e.message && e.message.includes('UNIQUE constraint failed')) {
      logWebhook('ticto', 'Duplicado (constraint)', 'ignorado');
      logPayloadCompleto('ticto', 'unknown', 'duplicado', 'UNIQUE constraint', null, 0, null, false, req.body);
      return res.json({ ok: true, duplicado: true });
    }
    console.error('Webhook Ticto:', e.message, e.stack);
    logWebhook('ticto', 'Erro: ' + e.message, 'erro');
    logPayloadCompleto('ticto', 'unknown', 'erro', e.message, null, 0, null, false, req.body);
    res.status(500).json({ erro: 'Erro interno' });
  }
});

// ══════════════════════════════════════════════
// LASTLINK
// ══════════════════════════════════════════════
router.post('/lastlink', (req, res) => {
  try {
    const body   = req.body;
    const evento = body.event_type || body.event || body.tipo || 'unknown';

    const s           = body.sale || body.data || body;
    const nomeProduto = s?.product_name || s?.produto_nome || null;
    const transactionId = s?.sale_id || s?.id || body.sale_id || body.id || null;

    // ── Eventos de REEMBOLSO ──
    const eventosReembolso = [
      'sale_refunded', 'sale.refunded', 'SALE_REFUNDED',
      'sale_chargedback', 'sale.chargedback', 'SALE_CHARGEDBACK',
      'refund', 'chargeback'
    ];
    if (eventosReembolso.some(e => e.toLowerCase() === evento.toLowerCase())) {
      const resultado = processarReembolso('lastlink', transactionId, body);
      const resumo = `Reembolso: ${nomeProduto || 'produto'} txn=${transactionId} → ${resultado.alterado ? 'OK' : resultado.motivo}`;
      logWebhook('lastlink', resumo, resultado.alterado ? 'ok' : 'ignorado');
      logPayloadCompleto('lastlink', evento, 'reembolso', resumo, transactionId, 0, nomeProduto, false, body);
      return res.json({ ok: true, reembolso: true, ...resultado });
    }

    // ── Eventos de VENDA válidos ──
    const validos = ['sale_approved','sale.approved','purchase_approved','SALE_APPROVED'];
    if (!validos.some(e => e.toLowerCase() === evento.toLowerCase())) {
      logPayloadCompleto('lastlink', evento, 'ignorado', 'Evento não reconhecido: ' + evento, transactionId, 0, nomeProduto, false, body);
      return res.json({ ok: true, ignorado: true });
    }

    // ── Deduplicação ──
    if (transactionId) {
      const existente = vendaJaExiste('lastlink', transactionId);
      if (existente) {
        logPayloadCompleto('lastlink', evento, 'duplicado', 'Duplicado txn=' + transactionId, transactionId, 0, nomeProduto, false, body);
        return res.json({ ok: true, duplicado: true, transaction_id: transactionId });
      }
    }

    const vinculo = resolverVinculo('lastlink', nomeProduto, null);

    const valorBruto = parseFloat(s?.amount || s?.valor || 0) / 100;
    const metodo     = (s?.payment_type || '').toLowerCase();
    const metodoPag  = metodo.includes('credit') || metodo.includes('card') ? 'cartao'
                     : metodo.includes('pix') ? 'pix'
                     : metodo.includes('bole') ? 'boleto' : metodo || null;

    salvarVenda({
      plataforma: 'lastlink', evento,
      ...vinculo,
      transaction_id:   transactionId,
      codigo_externo:   transactionId || s?.product_id || null,
      nome_externo:     nomeProduto,
      valor_bruto:      valorBruto,
      valor_liquido:    parseFloat(s?.net_amount || 0) / 100 || valorBruto * 0.9,
      metodo_pagamento: metodoPag,
      utm_source: s?.utm_source || null, utm_medium: s?.utm_medium || null,
      utm_campaign: s?.utm_campaign || null, src: s?.src || null,
      comprador_nome:  s?.customer?.name  || null,
      comprador_email: s?.customer?.email || null,
      comprador_fone:  s?.customer?.phone || null,
      afiliado_nome:   s?.affiliate?.name  || null,
      afiliado_email:  s?.affiliate?.email || null,
      afiliado_codigo: s?.affiliate?.id    || null,
      vendedor_nome: null, vendedor_email: null, vendedor_codigo: null,
      payload_raw: JSON.stringify(body),
    });

    const resumo = `${nomeProduto || 'produto'} — R$${valorBruto.toFixed(2)} txn=${transactionId} mapeado=${!!vinculo.oferta_id}`;
    logWebhook('lastlink', resumo);
    logPayloadCompleto('lastlink', evento, 'ok', resumo, transactionId, valorBruto, nomeProduto, !!vinculo.oferta_id, body);
    res.json({ ok: true, plataforma: 'lastlink', transaction_id: transactionId });

  } catch(e) {
    if (e.message && e.message.includes('UNIQUE constraint failed')) {
      logPayloadCompleto('lastlink', 'unknown', 'duplicado', 'UNIQUE constraint', null, 0, null, false, req.body);
      return res.json({ ok: true, duplicado: true });
    }
    console.error('Webhook Lastlink:', e.message, e.stack);
    logPayloadCompleto('lastlink', 'unknown', 'erro', e.message, null, 0, null, false, req.body);
    res.status(500).json({ erro: 'Erro interno' });
  }
});

module.exports = router;
