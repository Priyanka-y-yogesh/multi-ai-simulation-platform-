// ============================================
// 1. IMPORTS
// ============================================
const express = require('express');
const WebSocket = require('ws');
const http = require('http');
const path = require('path');
require('dotenv').config();

// Import MySQL
const { connectDB, getPool, closeDB } = require('./database/connection');
const dbOps = require('./database/operations');

const { SimulationEngine } = require('./simulation/engine');
const { setupRoutes } = require('./routes/api');

// ============================================
// 2. SUPPLY CHAIN IMPORTS
// ============================================
const supplyChainRoutes = require('./routes/supplychain');
const { SupplyChainSimulation } = require('./simulation/supplychain_sim');

// Fetch polyfill for Node.js
const fetch = (...args) => import('node-fetch').then(({ default: fetch }) => fetch(...args));

// ============================================
// 3. CREATE APP & SERVER
// ============================================
const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const PORT = process.env.PORT || 3000;
const engine = new SimulationEngine();

// ============================================
// 4. MIDDLEWARE
// ============================================
app.use(express.json());

// Serve static files from the same directory as server.js
app.use(express.static(__dirname));

// CORS Middleware
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
  next();
});

// ============================================
// 5. SUPPLY CHAIN ROUTES
// ============================================
app.use('/api/supplychain', supplyChainRoutes);

// ============================================
// 6. SETUP ROUTES
// ============================================
if (setupRoutes) {
  setupRoutes(app, engine);
}

// ============================================
// 7. API ROUTES
// ============================================

// Health check
app.get('/api/health', async (req, res) => {
  try {
    const pool = getPool();
    const isConnected = pool ? true : false;
    
    res.json({
      status: 'ok',
      running: engine.running || false,
      tick: engine.tick || 0,
      dbConnected: isConnected,
      timestamp: Date.now()
    });
  } catch (err) {
    res.json({
      status: 'ok',
      running: engine.running || false,
      tick: engine.tick || 0,
      dbConnected: false,
      timestamp: Date.now()
    });
  }
});

// Geocoding API (Nominatim - OpenStreetMap)
app.get('/api/geocode', async (req, res) => {
  const { q } = req.query;
  try {
    const response = await fetch(
      `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q + ', Bangalore')}&format=json&limit=5`
    );
    const data = await response.json();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'Geocoding failed' });
  }
});

// Places API (Overpass)
app.get('/api/places', async (req, res) => {
  const { type, lat, lng, radius = 3000 } = req.query;

  if (!type) {
    return res.json({ elements: [] });
  }

  const query = `
    [out:json];
    (
      node["amenity"="${type}"](around:${radius},${lat},${lng});
      way["amenity"="${type}"](around:${radius},${lat},${lng});
      node["healthcare"="${type}"](around:${radius},${lat},${lng});
    );
    out body;
  `;

  try {
    const response = await fetch(
      `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(query)}`
    );
    const data = await response.json();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'Failed to fetch places' });
  }
});

// Routing API (OpenRouteService)
app.get('/api/route', async (req, res) => {
  const { start, end } = req.query;
  const ORS_KEY = process.env.ORS_API_KEY;

  if (!ORS_KEY) {
    const [lat1, lng1] = start.split(',');
    const [lat2, lng2] = end.split(',');
    return res.json({
      route: [[parseFloat(lat1), parseFloat(lng1)], [parseFloat(lat2), parseFloat(lng2)]],
      distance: Math.hypot(lat2 - lat1, lng2 - lng1) * 111
    });
  }

  try {
    const [lat1, lng1] = start.split(',');
    const [lat2, lng2] = end.split(',');

    const response = await fetch(
      `https://api.openrouteservice.org/v2/directions/driving-car?api_key=${ORS_KEY}&start=${lng1},${lat1}&end=${lng2},${lat2}`
    );
    const data = await response.json();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: 'Routing failed' });
  }
});

// Get simulation state
app.get('/api/state', (req, res) => {
  const state = engine.getState ? engine.getState() : {
    running: engine.running || false,
    paused: engine.paused || false,
    tick: engine.tick || 0,
    seconds: engine.seconds || 0,
    kpis: engine.kpis || {
      travel: 0,
      energy: 0,
      ems: 0,
      delivery: 0,
      satisfy: 0,
      incidents: 0
    }
  };
  res.json(state);
});

// Start simulation
app.post('/api/simulation/start', (req, res) => {
  engine.start();
  res.json({ success: true, message: 'Simulation started' });
});

// Pause simulation
app.post('/api/simulation/pause', (req, res) => {
  engine.pause();
  res.json({ success: true, message: 'Simulation paused' });
});

// Resume simulation
app.post('/api/simulation/resume', (req, res) => {
  engine.resume();
  res.json({ success: true, message: 'Simulation resumed' });
});

// Reset simulation
app.post('/api/simulation/reset', (req, res) => {
  engine.reset();
  res.json({ success: true, message: 'Simulation reset' });
});

// ============================================
// 8. DATABASE API ROUTES
// ============================================

// Get KPI history
app.get('/api/history/kpis', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 100;
    const data = await dbOps.getKPIs(limit);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get KPI aggregates
app.get('/api/history/kpis/aggregate', async (req, res) => {
  try {
    const interval = req.query.interval || 'HOUR';
    const data = await dbOps.getKPIAggregates(interval);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get agent history
app.get('/api/history/agents/:agentId', async (req, res) => {
  try {
    const agentId = parseInt(req.params.agentId);
    const limit = parseInt(req.query.limit) || 100;
    const data = await dbOps.getAgentHistory(agentId, limit);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get agent trails
app.get('/api/history/trails', async (req, res) => {
  try {
    const type = req.query.type || null;
    const limit = parseInt(req.query.limit) || 100;
    const data = await dbOps.getAgentTrails(type, limit);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get events history
app.get('/api/history/events', async (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 50;
    const data = await dbOps.getEvents(limit);
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Save event (REST fallback)
app.post('/api/events', async (req, res) => {
  try {
    await dbOps.saveEvent(req.body);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get policies
app.get('/api/policies', async (req, res) => {
  try {
    const data = await dbOps.getAllPolicies();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Save policy
app.post('/api/policies', async (req, res) => {
  try {
    const { key, value } = req.body;
    await dbOps.savePolicy(key, value);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get database stats
app.get('/api/db/stats', async (req, res) => {
  try {
    const data = await dbOps.getStats();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Get database info
app.get('/api/db/info', async (req, res) => {
  try {
    const data = await dbOps.getDatabaseInfo();
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ============================================
// 9. EVENT IMPACT HELPER
// ============================================

function getEventImpact(eventType) {
  const impacts = {
    rush_hour: 'Traffic congestion +40%, travel time increased',
    earthquake: 'Mass casualty event, EMS fully mobilized',
    power_outage: 'Grid failure, backup systems activated',
    flood: 'Road closures, EMS on standby',
    mass_casualty: 'All EMS mobilized, emergency rooms critical',
    fire: 'Fire department dispatched, evacuations underway',
    protest: 'Road blocks, police mobilized',
    cyber_attack: 'System breach, security protocols activated'
  };
  return impacts[eventType] || 'Event impact unknown';
}

// ============================================
// 10. WEB SOCKET
// ============================================

wss.on('connection', (ws) => {
  console.log('[WS] Client connected');

  // Send initial data immediately when client connects
  const initialState = {
    type: 'SIM_UPDATE',
    payload: {
      tick: engine.tick || 0,
      seconds: engine.seconds || 0,
      running: engine.running || false,
      paused: engine.paused || false,
      kpis: engine.kpis || {
        travel: 45.2,
        energy: 78.5,
        ems: 12.3,
        delivery: 92.7,
        satisfy: 85.4,
        incidents: 3
      }
    }
  };
  ws.send(JSON.stringify(initialState));
  console.log('[WS] Initial data sent');

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      console.log('[WS] Received:', data.type);
      handleWSMessage(ws, data);
    } catch (err) {
      console.error('[WS] Parse error:', err);
    }
  });

  ws.on('close', () => {
    console.log('[WS] Client disconnected');
  });

  ws.on('error', (error) => {
    console.error('[WS] Error:', error);
  });
});

// ============================================
// 11. WEBSOCKET MESSAGE HANDLER
// ============================================

function handleWSMessage(ws, data) {
  const { type, payload } = data;

  switch (type) {
    case 'HANDSHAKE':
      ws.send(JSON.stringify({
        type: 'HANDSHAKE_ACK',
        payload: { 
          status: 'connected', 
          timestamp: Date.now(),
          server: 'AURORA Backend'
        }
      }));
      console.log('[WS] Handshake acknowledged');
      break;

    case 'START_SIM':
      engine.start();
      broadcastToAll({
        type: 'SIM_STARTED',
        payload: { status: 'running', timestamp: Date.now() }
      });
      console.log('[WS] Simulation started');
      break;

    case 'PAUSE_SIM':
      engine.pause();
      broadcastToAll({
        type: 'SIM_PAUSED',
        payload: { status: 'paused', timestamp: Date.now() }
      });
      console.log('[WS] Simulation paused');
      break;

    case 'RESUME_SIM':
      engine.resume();
      broadcastToAll({
        type: 'SIM_RESUMED',
        payload: { status: 'resumed', timestamp: Date.now() }
      });
      console.log('[WS] Simulation resumed');
      break;

    case 'RESET_SIM':
      engine.reset();
      broadcastToAll({
        type: 'SIM_RESET',
        payload: { status: 'reset', timestamp: Date.now() }
      });
      console.log('[WS] Simulation reset');
      break;

    case 'INJECT_EVENT':
      const eventType = payload?.eventType;
      const description = payload?.description || '';
      const severity = payload?.severity || 'medium';
      
      (async () => {
        try {
          await dbOps.saveEvent({
            type: eventType,
            description: description,
            severity: severity,
            impact: getEventImpact(eventType)
          });
          console.log('[DB] Event saved:', eventType);
        } catch (err) {
          console.error('[DB] Failed to save event:', err);
        }
      })();

      engine.injectEvent(eventType);

      const eventMessage = {
        type: 'EVENT_INJECTED',
        payload: {
          eventType: eventType,
          description: description,
          severity: severity,
          impact: getEventImpact(eventType),
          timestamp: Date.now()
        }
      };
      broadcastToAll(eventMessage);
      
      console.log('[WS] Event injected and broadcast:', eventType);
      break;

    case 'UPDATE_POLICY':
      engine.updatePolicy(payload?.policyKey, payload?.value);
      broadcastToAll({
        type: 'POLICY_UPDATED',
        payload: { policyKey: payload?.policyKey, value: payload?.value, timestamp: Date.now() }
      });
      console.log('[WS] Policy updated:', payload?.policyKey, '=', payload?.value);
      break;

    default:
      console.log('[WS] Unknown message type:', type);
      ws.send(JSON.stringify({
        type: 'ERROR',
        payload: { message: `Unknown message type: ${type}` }
      }));
  }
}

// ============================================
// 12. BROADCAST HELPER
// ============================================

function broadcastToAll(message) {
  const json = JSON.stringify(message);
  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(json);
    }
  });
}

// ============================================
// 13. BROADCAST SIMULATION STATE WITH DATABASE SAVING
// ============================================

setInterval(async () => {
  let state;
  if (engine.getState) {
    state = engine.getState();
  } else {
    state = {
      tick: engine.tick || 0,
      seconds: engine.seconds || 0,
      running: engine.running || false,
      paused: engine.paused || false,
      kpis: engine.kpis || {
        travel: 40 + Math.random() * 20,
        energy: 70 + Math.random() * 30,
        ems: 10 + Math.random() * 10,
        delivery: 85 + Math.random() * 15,
        satisfy: 80 + Math.random() * 20,
        incidents: Math.floor(Math.random() * 5)
      }
    };
  }

  if (!engine.running && engine.kpis) {
    engine.kpis.travel = 40 + Math.random() * 20;
    engine.kpis.energy = 70 + Math.random() * 30;
    engine.kpis.ems = 10 + Math.random() * 10;
    engine.kpis.delivery = 85 + Math.random() * 15;
    engine.kpis.satisfy = 80 + Math.random() * 20;
    engine.kpis.incidents = Math.floor(Math.random() * 5);
  }

  if (engine.running && !engine.paused) {
    engine.tick = (engine.tick || 0) + 1;
    engine.seconds = (engine.seconds || 0) + 1;
  }

  try {
    if (engine.running && state.kpis) {
      await dbOps.saveKPI(state.kpis);
    }
    
    if (state.agents && state.agents.length > 0) {
      await dbOps.logMultipleAgents(state.agents);
    }
    
    if (engine.running && (engine.tick % 30 === 0)) {
      await dbOps.saveSimulationState(state);
    }
  } catch (err) {
    console.error('[DB] Save error:', err.message);
  }

  const message = JSON.stringify({
    type: 'SIM_UPDATE',
    payload: state
  });

  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(message);
    }
  });
}, 1000);

// ============================================
// 14. SERVE FRONTEND
// ============================================

app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// ============================================
// 15. START SERVER
// ============================================

let supplyChainSim = null;

async function startServer() {
  try {
    await connectDB();
    
    server.listen(PORT, () => {
      console.log('='.repeat(60));
      console.log(`🚀 AURORA Backend running on http://localhost:${PORT}`);
      console.log(`📁 Serving files from: ${__dirname}`);
      console.log(`📡 WebSocket listening on ws://localhost:${PORT}`);
      console.log(`🐬 MySQL connected`);
      console.log(`📦 Supply Chain API available at http://localhost:${PORT}/api/supplychain`);
      console.log(`📍 API endpoints:`);
      console.log(`   - GET  /api/health`);
      console.log(`   - GET  /api/state`);
      console.log(`   - GET  /api/places?type=hospital&lat=12.9716&lng=77.5946`);
      console.log(`   - GET  /api/geocode?q=MG Road`);
      console.log(`   - GET  /api/route?start=12.9716,77.5946&end=12.9352,77.6245`);
      console.log(`   - GET  /api/history/kpis`);
      console.log(`   - GET  /api/history/events`);
      console.log(`   - GET  /api/db/stats`);
      console.log(`   - POST /api/simulation/start`);
      console.log(`   - POST /api/simulation/pause`);
      console.log(`   - POST /api/simulation/resume`);
      console.log(`   - POST /api/simulation/reset`);
      console.log(`   - POST /api/events (REST fallback)`);
      console.log(`   📦 Supply Chain:`);
      console.log(`   - GET  /api/supplychain/products`);
      console.log(`   - GET  /api/supplychain/inventory`);
      console.log(`   - GET  /api/supplychain/orders`);
      console.log(`   - GET  /api/supplychain/vehicles`);
      console.log(`   - GET  /api/supplychain/warehouses`);
      console.log(`   - POST /api/supplychain/simulation/start`);
      console.log(`   - POST /api/supplychain/simulation/reset`);
      console.log(`🌐 Open http://localhost:${PORT} in your browser`);
      console.log('='.repeat(60));

      // ============================================
      // 16. START SUPPLY CHAIN SIMULATION
      // ============================================
      supplyChainSim = new SupplyChainSimulation();
      
      // Add supply chain tracker to WebSocket connections
      wss.on('connection', (ws) => {
        if (supplyChainSim && supplyChainSim.tracker) {
          supplyChainSim.tracker.addClient(ws);
        }
      });
      
      console.log('✅ Supply Chain Simulation initialized');
    });
  } catch (err) {
    console.error('❌ Failed to start server:', err);
    process.exit(1);
  }
}

startServer();

// ============================================
// 17. GRACEFUL SHUTDOWN
// ============================================

process.on('SIGINT', async () => {
  console.log('\n🛑 Shutting down gracefully...');
  
  if (supplyChainSim) {
    supplyChainSim.stop();
  }
  
  wss.clients.forEach((client) => {
    client.close();
  });
  
  await closeDB();
  
  server.close(() => {
    console.log('✅ Server closed');
    process.exit(0);
  });
});

process.on('SIGTERM', async () => {
  console.log('\n🛑 Shutting down gracefully...');
  
  if (supplyChainSim) {
    supplyChainSim.stop();
  }
  
  await closeDB();
  server.close(() => {
    console.log('✅ Server closed');
    process.exit(0);
  });
});