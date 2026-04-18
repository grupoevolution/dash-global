const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const dbPath = process.env.DB_PATH || './data/dashboard.db';
const dbDir = path.dirname(dbPath);
if (!fs.existsSync(dbDir)) fs.mkdirSync(dbDir, { recursive: true });

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

function init() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      senha_hash TEXT NOT NULL,
      ativo INTEGER DEFAULT 1,
      criado_em TEXT DEFAULT (datetime('now'))
    );

    -- Categorias: as 4 grandes (Comercial, Orgânico, Tráfego, Afiliados)
    CREATE TABLE IF NOT EXISTS categorias (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      tipo TEXT NOT NULL, -- comercial | organico | pago | afiliado
      descricao TEXT,
      ativo INTEGER DEFAULT 1,
      criado_em TEXT DEFAULT (datetime('now'))
    );

    -- Ofertas: produto-pai (ex: TT Shop IA - C) vinculado a uma categoria
    CREATE TABLE IF NOT EXISTS ofertas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      descricao TEXT,
      tipo TEXT DEFAULT 'organico',
      categoria_id INTEGER REFERENCES categorias(id),
      cod_kiwify TEXT,
      cod_ticto TEXT,
      cod_lastlink TEXT,
      ativo INTEGER DEFAULT 1,
      criado_em TEXT DEFAULT (datetime('now'))
    );

    -- Planos: canal específico dentro de uma oferta (ex: Bio Instagram 197)
    CREATE TABLE IF NOT EXISTS planos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      descricao TEXT,
      oferta_id INTEGER NOT NULL REFERENCES ofertas(id),
      cod_kiwify TEXT,
      cod_ticto TEXT,
      cod_lastlink TEXT,
      ativo INTEGER DEFAULT 1,
      criado_em TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS vendas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plataforma TEXT NOT NULL,
      evento TEXT NOT NULL,
      oferta_id INTEGER REFERENCES ofertas(id),
      plano_id INTEGER REFERENCES planos(id),
      categoria_id INTEGER REFERENCES categorias(id),
      codigo_externo TEXT,
      nome_externo TEXT,
      valor_bruto REAL DEFAULT 0,
      valor_liquido REAL DEFAULT 0,
      metodo_pagamento TEXT,
      status TEXT DEFAULT 'aprovado',
      utm_source TEXT,
      utm_medium TEXT,
      utm_campaign TEXT,
      utm_content TEXT,
      src TEXT,
      comprador_nome TEXT,
      comprador_email TEXT,
      comprador_fone TEXT,
      afiliado_nome TEXT,
      afiliado_email TEXT,
      afiliado_codigo TEXT,
      vendedor_nome TEXT,
      vendedor_email TEXT,
      vendedor_codigo TEXT,
      payload_raw TEXT,
      data_venda TEXT DEFAULT (date('now')),
      criado_em TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS gastos_ads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fonte TEXT NOT NULL,
      data_gasto TEXT NOT NULL,
      valor REAL NOT NULL,
      campanha TEXT,
      criado_em TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS importacoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome_arquivo TEXT,
      plataforma TEXT,
      total_linhas INTEGER DEFAULT 0,
      total_importadas INTEGER DEFAULT 0,
      criado_em TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS vendedores (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      email TEXT,
      fone TEXT,
      pin TEXT,
      oferta_id INTEGER REFERENCES ofertas(id),
      ativo INTEGER DEFAULT 1,
      criado_em TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS webhook_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plataforma TEXT NOT NULL,
      status TEXT DEFAULT 'ok',
      payload_resumo TEXT,
      criado_em TEXT DEFAULT (datetime('now','localtime'))
    );

    -- Contas de anúncio integradas (Meta Ads, futuro Google Ads)
    CREATE TABLE IF NOT EXISTS integracoes_ads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      apelido TEXT NOT NULL,
      plataforma TEXT NOT NULL DEFAULT 'meta',
      account_id TEXT NOT NULL,
      access_token TEXT NOT NULL,
      ativo INTEGER DEFAULT 1,
      ultima_sincronizacao TEXT,
      criado_em TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_vendas_plataforma ON vendas(plataforma);
    CREATE INDEX IF NOT EXISTS idx_vendas_data       ON vendas(data_venda);
    CREATE INDEX IF NOT EXISTS idx_vendas_oferta     ON vendas(oferta_id);
    CREATE INDEX IF NOT EXISTS idx_vendas_plano      ON vendas(plano_id);
    CREATE INDEX IF NOT EXISTS idx_vendas_categoria  ON vendas(categoria_id);
    CREATE INDEX IF NOT EXISTS idx_vendas_status     ON vendas(status);
    CREATE INDEX IF NOT EXISTS idx_vendas_afiliado   ON vendas(afiliado_email);
    CREATE INDEX IF NOT EXISTS idx_gastos_data       ON gastos_ads(data_gasto);
  `);

  // ── Migrações para bancos existentes ──
  const migrations = [
    `ALTER TABLE vendas ADD COLUMN plano_id INTEGER REFERENCES planos(id)`,
    `ALTER TABLE vendas ADD COLUMN categoria_id INTEGER REFERENCES categorias(id)`,
    `CREATE TABLE IF NOT EXISTS planos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL, descricao TEXT,
      oferta_id INTEGER NOT NULL REFERENCES ofertas(id),
      cod_kiwify TEXT, cod_ticto TEXT, cod_lastlink TEXT,
      ativo INTEGER DEFAULT 1, criado_em TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS categorias (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL, tipo TEXT NOT NULL, descricao TEXT,
      ativo INTEGER DEFAULT 1, criado_em TEXT DEFAULT (datetime('now'))
    )`,
    `ALTER TABLE ofertas ADD COLUMN categoria_id INTEGER REFERENCES categorias(id)`,
    `CREATE TABLE IF NOT EXISTS webhook_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plataforma TEXT NOT NULL, status TEXT DEFAULT 'ok',
      payload_resumo TEXT, criado_em TEXT DEFAULT (datetime('now','localtime'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_vendas_plano ON vendas(plano_id)`,
    `CREATE INDEX IF NOT EXISTS idx_vendas_categoria ON vendas(categoria_id)`,
    `CREATE TABLE IF NOT EXISTS registros_vendedor (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      vendedor_id INTEGER NOT NULL, oferta_id INTEGER, produto_nome TEXT,
      data_registro TEXT NOT NULL, canal TEXT,
      qtd_leads INTEGER DEFAULT 0, qtd_conversoes INTEGER DEFAULT 0,
      valor_total REAL DEFAULT 0, status TEXT DEFAULT 'concluido',
      observacao TEXT, criado_em TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE TABLE IF NOT EXISTS integracoes_ads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      apelido TEXT NOT NULL, plataforma TEXT NOT NULL DEFAULT 'meta',
      account_id TEXT NOT NULL, access_token TEXT NOT NULL,
      ativo INTEGER DEFAULT 1, ultima_sincronizacao TEXT,
      criado_em TEXT DEFAULT (datetime('now'))
    )`,
    // v3: transaction_id para deduplicação de webhooks
    `ALTER TABLE vendas ADD COLUMN transaction_id TEXT`,
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_vendas_dedup ON vendas(plataforma, transaction_id) WHERE transaction_id IS NOT NULL`,
    // v4: produto_aliases — mapeamento flexível N aliases por produto
    `CREATE TABLE IF NOT EXISTS produto_aliases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      oferta_id INTEGER REFERENCES ofertas(id),
      plano_id INTEGER REFERENCES planos(id),
      plataforma TEXT NOT NULL DEFAULT 'todas',
      alias TEXT NOT NULL,
      criado_em TEXT DEFAULT (datetime('now')),
      UNIQUE(plataforma, alias)
    )`,
    `CREATE INDEX IF NOT EXISTS idx_aliases_lookup ON produto_aliases(plataforma, alias)`,
    // v4: produtos_pendentes — fila de produtos não reconhecidos
    `CREATE TABLE IF NOT EXISTS produtos_pendentes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plataforma TEXT NOT NULL,
      nome_externo TEXT NOT NULL,
      codigo_externo TEXT,
      qtd_ocorrencias INTEGER DEFAULT 1,
      valor_acumulado REAL DEFAULT 0,
      resolvido INTEGER DEFAULT 0,
      oferta_id_destino INTEGER REFERENCES ofertas(id),
      plano_id_destino INTEGER REFERENCES planos(id),
      criado_em TEXT DEFAULT (datetime('now')),
      atualizado_em TEXT DEFAULT (datetime('now')),
      UNIQUE(plataforma, nome_externo)
    )`,
    // v4: venda_eventos — auditoria de mudanças de status
    `CREATE TABLE IF NOT EXISTS venda_eventos (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      venda_id INTEGER NOT NULL REFERENCES vendas(id),
      status_anterior TEXT,
      status_novo TEXT NOT NULL,
      origem TEXT DEFAULT 'webhook',
      payload_raw TEXT,
      criado_em TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_venda_eventos_venda ON venda_eventos(venda_id)`,
    // v5: webhook_payloads — log COMPLETO de todos os webhooks recebidos
    `CREATE TABLE IF NOT EXISTS webhook_payloads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      plataforma TEXT NOT NULL,
      evento TEXT,
      status_processamento TEXT DEFAULT 'ok',
      resumo TEXT,
      transaction_id TEXT,
      valor_extraido REAL DEFAULT 0,
      produto_nome TEXT,
      produto_mapeado INTEGER DEFAULT 0,
      payload_completo TEXT NOT NULL,
      data_evento TEXT,
      criado_em TEXT DEFAULT (datetime('now'))
    )`,
    `CREATE INDEX IF NOT EXISTS idx_wp_plataforma_data ON webhook_payloads(plataforma, data_evento)`,
    `CREATE INDEX IF NOT EXISTS idx_wp_data ON webhook_payloads(data_evento)`,
    // v6: importacao_id para vincular vendas à importação específica (delete individual)
    `ALTER TABLE vendas ADD COLUMN importacao_id INTEGER REFERENCES importacoes(id)`,
    `CREATE INDEX IF NOT EXISTS idx_vendas_importacao ON vendas(importacao_id)`,
    // v7: índices para matching retroativo (email + produto + data)
    `CREATE INDEX IF NOT EXISTS idx_vendas_email_data ON vendas(comprador_email, data_venda)`,
    `CREATE INDEX IF NOT EXISTS idx_vendas_codigo_externo ON vendas(plataforma, codigo_externo)`,
  ];
  for (const sql of migrations) {
    try { db.exec(sql); } catch(e) { /* já existe */ }
  }

  // ══════════════════════════════════════════════
  // MIGRATION RETROATIVA v7 — Corrige reembolsos antigos
  // ══════════════════════════════════════════════
  // Problema: webhooks antigos da Ticto salvaram transaction_id=null (código buscava
  // campos errados). Kiwify não salvava order_ref no codigo_externo, fazendo reembolsos
  // não encontrarem vendas importadas via CSV.
  //
  // Esta migration:
  // 1. Percorre webhook_payloads de vendas OK e preenche transaction_id/codigo_externo
  //    das vendas correspondentes
  // 2. Re-processa webhooks de reembolso que falharam (venda_nao_encontrada + sem_txn_id)
  // 3. É idempotente — pode rodar várias vezes sem efeito colateral
  // ══════════════════════════════════════════════
  try {
    const jaRodou = db.prepare(
      "SELECT value FROM meta_config WHERE key='migration_v7_reembolsos' LIMIT 1"
    ).get();

    // Cria tabela meta_config se não existir (para rastrear migrations)
    db.exec(`
      CREATE TABLE IF NOT EXISTS meta_config (
        key TEXT PRIMARY KEY,
        value TEXT,
        atualizado_em TEXT DEFAULT (datetime('now'))
      )
    `);

    const jaRodou2 = db.prepare(
      "SELECT value FROM meta_config WHERE key='migration_v7_reembolsos' LIMIT 1"
    ).get();

    if (!jaRodou2) {
      console.log('🔄 Rodando migration v7: corrigindo reembolsos antigos...');

      const stats = {
        ticto_txn_preenchidos: 0,
        kiwify_cod_preenchidos: 0,
        ticto_reembolsos_aplicados: 0,
        kiwify_reembolsos_aplicados: 0,
        ticto_match_email: 0,
        kiwify_match_email: 0,
      };

      // ── PASSO 1: Preencher transaction_id e codigo_externo das vendas existentes ──
      // Para cada webhook OK (venda), tenta casar com venda no banco e atualizar IDs
      const webhooksOk = db.prepare(`
        SELECT id, plataforma, produto_nome, valor_extraido, payload_completo, data_evento
        FROM webhook_payloads
        WHERE status_processamento = 'ok'
        ORDER BY id ASC
      `).all();

      console.log(`  → ${webhooksOk.length} webhooks OK para processar...`);

      db.transaction(() => {
        for (const w of webhooksOk) {
          try {
            const p = JSON.parse(w.payload_completo);

            if (w.plataforma === 'ticto') {
              // Extrai os 4 identificadores do payload Ticto
              const order = p.order || {};
              const txnHash = order.transaction_hash || p.transaction?.hash;
              const orderHash = order.hash;
              const orderId = order.id ? String(order.id) : null;
              const email = p.customer?.email;
              const prodNome = p.item?.product_name || w.produto_nome;

              if (!txnHash && !orderHash && !orderId) continue;

              // Busca venda no banco por email+produto+data
              if (email && prodNome) {
                const venda = db.prepare(`
                  SELECT id, transaction_id, codigo_externo FROM vendas
                  WHERE plataforma='ticto' AND comprador_email=? AND nome_externo=?
                    AND data_venda = ? AND (transaction_id IS NULL OR transaction_id = '')
                  LIMIT 1
                `).get(email, prodNome, w.data_evento);

                if (venda) {
                  db.prepare(`
                    UPDATE vendas
                    SET transaction_id = COALESCE(NULLIF(transaction_id,''), ?),
                        codigo_externo = COALESCE(NULLIF(codigo_externo,''), ?)
                    WHERE id = ?
                  `).run(txnHash || orderId, orderHash || txnHash || orderId, venda.id);
                  stats.ticto_txn_preenchidos++;
                }
              }
            } else if (w.plataforma === 'kiwify') {
              // Kiwify: payload flat no body
              const orderId = p.order_id || p.order?.order_id;
              const orderRef = p.order_ref || p.order?.order_ref;
              const email = p.Customer?.email || p.customer?.email;
              const prodNome = p.Product?.product_name || w.produto_nome;

              if (!orderId && !orderRef) continue;
              if (!email || !prodNome) continue;

              const venda = db.prepare(`
                SELECT id, transaction_id, codigo_externo FROM vendas
                WHERE plataforma='kiwify' AND comprador_email=? AND nome_externo=?
                  AND data_venda = ?
                  AND (codigo_externo IS NULL OR codigo_externo = '' OR transaction_id IS NULL OR transaction_id = '')
                LIMIT 1
              `).get(email, prodNome, w.data_evento);

              if (venda) {
                db.prepare(`
                  UPDATE vendas
                  SET transaction_id = COALESCE(NULLIF(transaction_id,''), ?),
                      codigo_externo = COALESCE(NULLIF(codigo_externo,''), ?)
                  WHERE id = ?
                `).run(orderId || orderRef, orderRef || orderId, venda.id);
                stats.kiwify_cod_preenchidos++;
              }
            }
          } catch (e) { /* payload inválido, ignora */ }
        }
      })();

      console.log(`  ✓ Ticto: ${stats.ticto_txn_preenchidos} vendas com transaction_id preenchido`);
      console.log(`  ✓ Kiwify: ${stats.kiwify_cod_preenchidos} vendas com codigo_externo preenchido`);

      // ── PASSO 2: Re-processar reembolsos que falharam ──
      const reembolsosFalhos = db.prepare(`
        SELECT id, plataforma, produto_nome, valor_extraido, payload_completo, data_evento, resumo
        FROM webhook_payloads
        WHERE status_processamento = 'reembolso'
          AND (resumo LIKE '%venda_nao_encontrada%' OR resumo LIKE '%sem transaction_id%')
        ORDER BY id ASC
      `).all();

      console.log(`  → ${reembolsosFalhos.length} reembolsos falhos para re-processar...`);

      db.transaction(() => {
        for (const r of reembolsosFalhos) {
          try {
            const p = JSON.parse(r.payload_completo);
            let vendaId = null;

            if (r.plataforma === 'ticto') {
              const order = p.order || {};
              const txnHash = order.transaction_hash || p.transaction?.hash;
              const orderHash = order.hash;
              const orderId = order.id ? String(order.id) : null;
              const email = p.customer?.email;
              const prodNome = p.item?.product_name || r.produto_nome;

              // Tenta matchar por transaction_id OU codigo_externo
              const candidatos = [txnHash, orderHash, orderId].filter(Boolean);
              for (const c of candidatos) {
                const v = db.prepare(`
                  SELECT id FROM vendas WHERE plataforma='ticto'
                    AND (transaction_id=? OR codigo_externo=?) AND status='aprovado' LIMIT 1
                `).get(c, c);
                if (v) { vendaId = v.id; break; }
              }

              // Fallback: match por email+produto+data (±1 dia)
              if (!vendaId && email && prodNome) {
                const v = db.prepare(`
                  SELECT id FROM vendas WHERE plataforma='ticto'
                    AND comprador_email=? AND nome_externo=?
                    AND status='aprovado'
                    AND date(data_venda) BETWEEN date(?,'-1 day') AND date(?,'+1 day')
                  ORDER BY ABS(julianday(data_venda) - julianday(?)) ASC
                  LIMIT 1
                `).get(email, prodNome, r.data_evento, r.data_evento, r.data_evento);
                if (v) { vendaId = v.id; stats.ticto_match_email++; }
              }

              if (vendaId) {
                db.prepare(`UPDATE vendas SET status='reembolsado' WHERE id=?`).run(vendaId);
                db.prepare(`
                  INSERT INTO venda_eventos (venda_id, status_anterior, status_novo, origem, payload_raw, criado_em)
                  VALUES (?,'aprovado','reembolsado','migration_v7',?,datetime('now'))
                `).run(vendaId, r.payload_completo);
                stats.ticto_reembolsos_aplicados++;
              }
            } else if (r.plataforma === 'kiwify') {
              const orderId = p.order_id || p.order?.order_id;
              const orderRef = p.order_ref || p.order?.order_ref;
              const email = p.Customer?.email || p.customer?.email;
              const prodNome = p.Product?.product_name || r.produto_nome;

              const candidatos = [orderId, orderRef].filter(Boolean);
              for (const c of candidatos) {
                const v = db.prepare(`
                  SELECT id FROM vendas WHERE plataforma='kiwify'
                    AND (transaction_id=? OR codigo_externo=?) AND status='aprovado' LIMIT 1
                `).get(c, c);
                if (v) { vendaId = v.id; break; }
              }

              // Fallback: match por email+produto+data
              if (!vendaId && email && prodNome) {
                const v = db.prepare(`
                  SELECT id FROM vendas WHERE plataforma='kiwify'
                    AND comprador_email=? AND nome_externo=?
                    AND status='aprovado'
                    AND date(data_venda) BETWEEN date(?,'-2 day') AND date(?,'+2 day')
                  ORDER BY ABS(julianday(data_venda) - julianday(?)) ASC
                  LIMIT 1
                `).get(email, prodNome, r.data_evento, r.data_evento, r.data_evento);
                if (v) { vendaId = v.id; stats.kiwify_match_email++; }
              }

              if (vendaId) {
                db.prepare(`UPDATE vendas SET status='reembolsado' WHERE id=?`).run(vendaId);
                db.prepare(`
                  INSERT INTO venda_eventos (venda_id, status_anterior, status_novo, origem, payload_raw, criado_em)
                  VALUES (?,'aprovado','reembolsado','migration_v7',?,datetime('now'))
                `).run(vendaId, r.payload_completo);
                stats.kiwify_reembolsos_aplicados++;
              }
            }
          } catch (e) { /* payload inválido */ }
        }
      })();

      console.log(`  ✓ Ticto: ${stats.ticto_reembolsos_aplicados} reembolsos aplicados (${stats.ticto_match_email} por email+produto)`);
      console.log(`  ✓ Kiwify: ${stats.kiwify_reembolsos_aplicados} reembolsos aplicados (${stats.kiwify_match_email} por email+produto)`);

      // Marca migration como concluída
      db.prepare(`
        INSERT INTO meta_config (key, value) VALUES ('migration_v7_reembolsos', ?)
      `).run(JSON.stringify({ ...stats, concluido_em: new Date().toISOString() }));

      console.log('✅ Migration v7 concluída!');
    } else {
      console.log('✓ Migration v7 já executada anteriormente, pulando.');
    }
  } catch(e) {
    console.error('⚠️ Erro na migration v7:', e.message);
  }

  // Admin padrão
  const ac = db.prepare('SELECT COUNT(*) as c FROM admins').get();
  if (ac.c === 0) {
    const bcrypt = require('bcryptjs');
    db.prepare('INSERT INTO admins (nome, email, senha_hash) VALUES (?,?,?)')
      .run('Administrador', 'admin@dashboard.com', bcrypt.hashSync('admin123', 10));
    console.log('Admin criado: admin@dashboard.com / admin123 — TROQUE A SENHA!');
  }

  // Categorias obrigatórias — garante que todas existam (insert only se ausente, nunca apaga)
  const catsObrigatorias = [
    ['Comercial',  'comercial',  'Vendas feitas pela equipe comercial'],
    ['Orgânico',   'organico',   'Vendas orgânicas, bio links'],
    ['Tráfego',    'pago',       'Vendas via tráfego pago (Meta, Google, TikTok Ads)'],
    ['Afiliados',  'afiliado',   'Vendas realizadas por afiliados'],
    ['Order Bump',   'orderbump',    'Produtos vendidos como order bump'],
    ['Lives',        'live',         'Vendas via lives (Instagram, TikTok)'],
    ['Recuperação',  'recuperacao',  'Vendas recuperadas (remarketing, follow-up)'],
  ];
  const insCat = db.prepare("INSERT INTO categorias (nome, tipo, descricao) SELECT ?,?,? WHERE NOT EXISTS (SELECT 1 FROM categorias WHERE tipo=?)");
  let catsInseridas = 0;
  for (const [nome, tipo, desc] of catsObrigatorias) {
    const r = insCat.run(nome, tipo, desc, tipo);
    if (r.changes > 0) { console.log(`Categoria adicionada: ${nome}`); catsInseridas++; }
  }
  if (catsInseridas === 0) console.log('Categorias OK.');

  // ── Seed de produtos (upsert — funciona mesmo com banco existente) ──
  {
    const getCat = tipo => db.prepare("SELECT id FROM categorias WHERE tipo=? AND ativo=1 LIMIT 1").get(tipo)?.id || null;
    const catT = getCat('pago');
    const catO = getCat('organico');
    const catC = getCat('comercial');
    const catA = getCat('afiliado');
    const catB = getCat('orderbump');
    const catL = getCat('live');
    const catR = getCat('recuperacao');

    // [nome, categoria_id, cod_kiwify, cod_ticto, cod_lastlink]
    const produtos = [
      // ── Lives (Instagram Live e TikTok Live)
      ['TT Shop IA - IL',         catL, 'Laboratório de Influencers IA - IL',  null,     null],
      ['TT Shop IA - LT',         catL, 'Laboratório de Influencers IA - LT',  null,     null],
      // ── Orgânico (canais bio, stories, mensagem)
      ['TT Shop IA - BI',         catO, 'Laboratório de Influencers IA - BI',  null,     null],
      ['TT Shop IA - BT',         catO, 'Laboratório de Influencers IA - BT',  null,     null],
      ['TT Shop IA - SI',         catO, 'Laboratório de Influencers IA - SI',  null,     null],
      ['TT Shop IA - ST',         catO, 'Laboratório de Influencers IA - ST',  null,     null],
      ['TT Shop IA - M',          catO, 'Laboratório de Influencers IA - M',   null,     null],
      ['TT Shop IA - Orgânico',   catO, 'Laboratório de Influencers IA - O',   '106929', 'TT Shop IA - O'],
      // ── Comercial
      ['TT Shop IA - Comercial',  catC, 'TT Shop IA - C', '106939', 'TT Shop IA - C'],
      ['Comunidade - Comercial',  catC, 'Comunidade Influencers IA - C', '106950', 'Comunidade Influencers IA - C'],
      // ── Afiliados
      ['TT Shop IA - Afiliados',  catA, 'TT Shop IA - A', null,     'TT Shop IA - A'],
      ['Comunidade - Afiliados',  catA, 'Comunidade Influencers IA - A', null, null],
      // ── Orgânico Comunidade
      ['Comunidade - Orgânico',   catO, 'Comunidade Influencers IA - O', '106930', 'Comunidade Influencers IA - O'],
      // ── Tráfego (sem produto Kiwify)
      ['TT Shop IA - Tráfego',    catT, null, '106914', 'TT Shop IA - T'],
      ['Comunidade - Tráfego',    catT, null, '106927', 'Comunidade Influencers IA - T'],
      // ── Order Bump
      ['Acesso Vitalício',        catB, 'Acesso Vitalício', '106922', 'Acesso Vitalício'],
      ['Seja meu Sócio',          catB, 'Seja meu Sócio',   '106923', 'Seja meu sócio'],
      ['+120 Prompts Ultra-realista', catB, '+120 Prompts Ultra-realista', '109131', null],
      // ── Lives
      ['TT Shop IA - LG',         catL, 'Laboratório de Influencers IA - LG', null, null],
      // ── Orgânico (novos)
      ['TT Shop IA - SG',         catO, 'Laboratório de Influencers IA - SG', null, null],
      ['TT Shop IA - ID',         catO, 'Laboratório de Influencers IA - ID', null, null],
      ['TT Shop IA - IF',         catO, 'Laboratório de Influencers IA - IF', null, null],
      // ── Recuperação
      ['TT Shop IA - Recuperação',    catR, 'Laboratório de Influencers IA - RE', null, null],
      ['Comunidade - Recuperação',    catR, 'Comunidade Influencers IA - RE',     null, null],
    ];

    // Aliases antigos (InfluLab) que devem continuar mapeando para os mesmos produtos
    // Garante compatibilidade com vendas históricas
    const aliasesLegados = [
      ['InfluLab - IL', 'kiwify', 'TT Shop IA - IL'],
      ['InfluLab - LT', 'kiwify', 'TT Shop IA - LT'],
      ['InfluLab - BI', 'kiwify', 'TT Shop IA - BI'],
      ['InfluLab - BT', 'kiwify', 'TT Shop IA - BT'],
      ['InfluLab - SI', 'kiwify', 'TT Shop IA - SI'],
      ['InfluLab - ST', 'kiwify', 'TT Shop IA - ST'],
      ['InfluLab - M',  'kiwify', 'TT Shop IA - M'],
      ['InfluLab - O',  'kiwify', 'TT Shop IA - Orgânico'],
    ];

    // Insere apenas os que ainda não existem (verifica pelo nome)
    const existe = db.prepare("SELECT id FROM ofertas WHERE nome=? LIMIT 1");
    const ins    = db.prepare('INSERT INTO ofertas (nome, categoria_id, cod_kiwify, cod_ticto, cod_lastlink) VALUES (?,?,?,?,?)');
    let inseridos = 0;
    for (const p of produtos) {
      if (!existe.get(p[0])) { ins.run(...p); inseridos++; }
    }
    if (inseridos > 0) console.log(`${inseridos} produto(s) padrão inserido(s).`);

    // ── Sincroniza produtos existentes: garante categoria e cod_kiwify corretos ──
    // Usa COALESCE para só sobrescrever cod_kiwify se ainda estiver vazio
    const sync = db.prepare(`
      UPDATE ofertas
      SET categoria_id = ?,
          cod_kiwify   = CASE WHEN cod_kiwify IS NULL OR cod_kiwify = '' THEN ? ELSE cod_kiwify END
      WHERE nome = ? AND ativo = 1
    `);
    for (const [nome, catId, kiwify] of produtos) {
      sync.run(catId, kiwify, nome);
    }
    console.log('Produtos sincronizados.');

    // ── Gera aliases automáticos a partir dos cod_kiwify/cod_ticto/cod_lastlink existentes ──
    const insAlias = db.prepare(`
      INSERT INTO produto_aliases (oferta_id, plano_id, plataforma, alias)
      SELECT ?, ?, ?, ?
      WHERE NOT EXISTS (SELECT 1 FROM produto_aliases WHERE plataforma=? AND alias=?)
    `);
    let aliasCount = 0;

    // Aliases de ofertas
    const todasOfertas = db.prepare('SELECT id, nome, cod_kiwify, cod_ticto, cod_lastlink FROM ofertas WHERE ativo=1').all();
    for (const o of todasOfertas) {
      if (o.cod_kiwify) { const r = insAlias.run(o.id, null, 'kiwify', o.cod_kiwify, 'kiwify', o.cod_kiwify); aliasCount += r.changes; }
      if (o.cod_ticto)  { const r = insAlias.run(o.id, null, 'ticto', o.cod_ticto, 'ticto', o.cod_ticto); aliasCount += r.changes; }
      if (o.cod_lastlink) { const r = insAlias.run(o.id, null, 'lastlink', o.cod_lastlink, 'lastlink', o.cod_lastlink); aliasCount += r.changes; }
      // Alias pelo nome da oferta (todas as plataformas)
      const r = insAlias.run(o.id, null, 'todas', o.nome, 'todas', o.nome);
      aliasCount += r.changes;
    }

    // Aliases de planos
    const todosPlanos = db.prepare('SELECT id, oferta_id, nome, cod_kiwify, cod_ticto, cod_lastlink FROM planos WHERE ativo=1').all();
    for (const p of todosPlanos) {
      if (p.cod_kiwify) { const r = insAlias.run(null, p.id, 'kiwify', p.cod_kiwify, 'kiwify', p.cod_kiwify); aliasCount += r.changes; }
      if (p.cod_ticto)  { const r = insAlias.run(null, p.id, 'ticto', p.cod_ticto, 'ticto', p.cod_ticto); aliasCount += r.changes; }
      if (p.cod_lastlink) { const r = insAlias.run(null, p.id, 'lastlink', p.cod_lastlink, 'lastlink', p.cod_lastlink); aliasCount += r.changes; }
      const r = insAlias.run(null, p.id, 'todas', p.nome, 'todas', p.nome);
      aliasCount += r.changes;
    }

    // Inserir aliases legados (nomes antigos InfluLab → mesmo produto)
    for (const [aliasNome, plat, ofertaNome] of aliasesLegados) {
      const of = db.prepare('SELECT id FROM ofertas WHERE nome=? AND ativo=1 LIMIT 1').get(ofertaNome);
      if (of) {
        const r = insAlias.run(of.id, null, plat, aliasNome, plat, aliasNome);
        aliasCount += r.changes;
      }
    }

    if (aliasCount > 0) console.log(`${aliasCount} alias(es) gerado(s) automaticamente.`);
  }

  console.log('Banco inicializado.');
}

module.exports = { db, init };
