AEGIS — ESPECIFICACIÓN DEL SISTEMA
1. PROPÓSITO

AEGIS es una plataforma de trading automatizado asistida por agentes de IA.

La arquitectura conecta:

INTERFAZ WEB
       ↓
API SERVER EN REPLIT
       ↓
AGENTES / ORQUESTADOR DE IA
       ↓
GATEWAY PÚBLICO NGROK
       ↓
AEGIS BRIDGE EN PC DEL USUARIO
       ↓
IBKR CLIENT PORTAL GATEWAY
       ↓
CUENTA IBKR PAPER / LIVE
2. ENTORNOS
Replit

Responsable de:

interfaz web;
API;
motor de agentes;
orquestador de IA;
generación de señales;
análisis técnico;
memoria y análisis histórico;
configuración de riesgo;
decisiones de trading;
envío de solicitudes al gateway.
PC del usuario

Responsable de:

AEGIS Bridge;
conexión local con IBKR Client Portal Gateway;
acceso a datos históricos almacenados localmente;
comunicación con IBKR;
exposición controlada mediante ngrok.
3. FLUJO CORRECTO DEL SISTEMA
FASE A — CONEXIÓN

La aplicación NO usa un login tradicional.

La interfaz debe verificar:

gatewayUrl
accountId
mode
connected

El flujo es:

Replit
   ↓
gatewayUrl (ngrok)
   ↓
AEGIS Bridge
   ↓
IBKR Gateway local
4. REGLA CRÍTICA DE IBKR

Replit NO debe iniciar sesión automáticamente en IBKR.

Replit NO debe destruir la sesión existente.

Replit NO debe provocar reautenticaciones repetitivas.

La sesión de IBKR es gestionada por el usuario mediante:

IBKR Gateway
AEGIS Bridge
ngrok

El sistema de Replit debe principalmente:

VERIFICAR ESTADO
↓
USAR CONEXIÓN EXISTENTE
↓
OPERAR SOLO SI LA SESIÓN ES VÁLIDA
5. PROBLEMA ACTUAL A INVESTIGAR

El código actual tiene varios lugares donde el sistema puede marcar:

connected: false

El diagnóstico encontró estas zonas:

ibkr-client.ts
agent-engine.ts
account.ts
config.ts

El sistema consulta:

/iserver/auth/status

Y existe lógica de:

reauthenticate()

que utiliza:

/iserver/auth/ssodh/init

Esto debe ser revisado cuidadosamente porque puede estar causando que una sesión previamente funcional sea marcada como no conectada.

6. REGLA DE SEGURIDAD
Está prohibido:

❌ Modificar el AEGIS Bridge automáticamente.
❌ Modificar archivos del PC del usuario desde Replit.
❌ Reiniciar IBKR Gateway.
❌ Reiniciar ngrok.
❌ Cambiar gatewayUrl automáticamente.
❌ Cambiar accountId automáticamente.
❌ Cambiar paper/live automáticamente.
❌ Ejecutar reautenticación repetitiva.
❌ Marcar permanentemente connected=false por un único fallo transitorio de red.
❌ Inventar datos de mercado.
❌ Usar precios simulados cuando el sistema afirma estar conectado a IBKR.

7. AGENTES DE IA

Los agentes deben trabajar en paralelo.

Su flujo esperado:

CAPITAL DISPONIBLE
        ↓
CONFIGURACIÓN DE RIESGO
        ↓
CÁLCULO DE POSICIONES MÁXIMAS
        ↓
SELECCIÓN DE UNIVERSO DE EMPRESAS
        ↓
LECTURA DE DATOS HISTÓRICOS
        ↓
CONSULTA DE MEMORIA PREVIA DE IA
        ↓
ANÁLISIS NUEVO
        ↓
GENERACIÓN DE SEÑALES
        ↓
RANKING DE CANDIDATOS
        ↓
VALIDACIÓN DE RIESGO
        ↓
DECISIÓN DE TRADE
        ↓
ORDEN A IBKR
8. DATOS HISTÓRICOS

El sistema debe usar los datos históricos reales disponibles.

Si una empresa se analiza por primera vez:

usar aproximadamente el último año disponible

Si ya fue analizada anteriormente:

usar:
- históricos existentes
- análisis anteriores
- memoria generada por IA

El sistema debe construir análisis progresivos.

No debe empezar desde cero cada ciclo si ya existe conocimiento útil.

9. SEÑALES

Actualmente se observan seis señales:

AAPL
MSFT
NVDA
TSLA
SPY
AMZN

Las señales se actualizan, por lo que no parecen ser completamente estáticas.

Sin embargo, se detectó un problema grave:

Los precios cambiaron de manera extremadamente grande entre ciclos de aproximadamente un minuto.

Ejemplo:

AAPL
320.13
↓
174.72
NVDA
217.88
↓
115.44

Esto debe investigarse antes de permitir operaciones.

El diagnóstico del código indica que las señales aparentemente toman el precio desde la última barra histórica:

bars.at(-1)?.c

y el proyecto declara que no debería existir fallback a precios locales, simulados o ficticios.

Por lo tanto, debe determinarse:

¿qué barras llegan?
¿de qué fuente?
¿qué periodo?
¿qué conid?
¿qué timestamp?
¿por qué el precio cambia drásticamente?
10. OPERACIONES

Una señal buy NO debe generar automáticamente una orden sin pasar por:

SEÑAL
↓
VALIDACIÓN DE CONEXIÓN IBKR
↓
VALIDACIÓN DE CUENTA
↓
CAPITAL DISPONIBLE
↓
BUYING POWER
↓
LÍMITE DE POSICIONES
↓
RIESGO
↓
STOP LOSS
↓
TAKE PROFIT
↓
VALIDACIÓN FINAL
↓
ORDEN
11. CUENTA ACTUAL OBSERVADA

El sistema reportó:

totalValue: 448.42
cashBalance: 10
buyingPower: 10

Configuración de riesgo observada anteriormente:

capitalAllocationUsd: 4
fractionalSharesEnabled: true
maxPositionSizePct: 100
maxDailyLossPct: 20
maxOpenPositions: 1
stopLossDefault: 8
takeProfitDefault: 16
allowShort: false
maxLeverageRatio: 1

Esto debe ser respetado por el motor de trading.

12. ENDPOINTS CONFIRMADOS

Funcionan:

GET /api/agent/status
GET /api/account/summary
GET /api/agent/logs
GET /api/agent/signals
GET /api/config/ibkr
GET /api/config/risk

Los endpoints:

/api/positions
/api/orders

devolvieron 404, por lo tanto no deben asumirse como endpoints válidos.

La aplicación debe usar los endpoints realmente implementados, probablemente bajo rutas relacionadas con /account.

13. ESTADO ACTUAL

El agente puede mostrar:

state: running

mientras simultáneamente:

IBKR connected: false

Esto significa que deben distinguirse claramente dos estados:

ESTADO DEL MOTOR DE IA

y:

ESTADO OPERATIVO DE IBKR

El agente puede estar ejecutando análisis mientras IBKR no está disponible para trading.

14. OBJETIVO DE LA REPARACIÓN

Replit debe:

Primero diagnosticar

Sin modificar infraestructura externa.

Segundo corregir

Solo el código de Replit necesario.

Tercero verificar

Que:

Agentes → generan datos coherentes
Datos históricos → precios correctos
Gateway → conexión estable
Bridge → no modificado
IBKR → sesión no reiniciada
Señales → ranking dinámico
Capital → cálculo correcto
Posiciones → cálculo correcto
Órdenes → solo después de validaciones
15. PROTOCOLO DE CAMBIOS

Antes de modificar cualquier archivo:

1. Identificar archivo.
2. Explicar problema.
3. Explicar cambio.
4. Crear respaldo.
5. Modificar únicamente el componente necesario.
6. Ejecutar pruebas.
7. Verificar que IBKR/Bridge/ngrok no fueron tocados.
Mi recomendación ahora