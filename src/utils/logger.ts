/**
 * Structured Logging System
 * Location: src/utils/logger.ts
 * 
 * This module provides structured logging for the HTTP MCP server using Pino.
 * It includes request correlation, security redaction, and environment-specific
 * configuration for development and production environments.
 */

import { pino } from 'pino';
import { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'crypto';

interface LogConfig {
  level: string;
  environment: string;
  serviceName: string;
  version: string;
}

export const createLogger = (config: LogConfig) => {
  const pinoConfig: pino.LoggerOptions = {
    level: config.level,
    name: config.serviceName,
    formatters: {
      level: (label) => ({ level: label.toUpperCase() }),
      bindings: (bindings) => ({
        pid: bindings.pid,
        hostname: bindings.hostname,
        service: config.serviceName,
        version: config.version,
        environment: config.environment
      })
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers["mcp-session-id"]',
        'hubspot_token',
        'jwt_secret',
        'password',
        'token',
        'access_token',
        'bearer',
        'req.body.params.arguments.properties.hubspot_access_token',
        // Belt-and-suspenders against an error object that attaches an auth
        // header (M3 / security S5). `err` is the serialized error key (see
        // serializers below); `err.message`/`err.stack` are strings that the
        // function censor scrubs for inline `Bearer <token>` material, while a
        // nested `Authorization` header object is censored wholesale.
        'err.config.headers.authorization',
        'err.config.headers.Authorization',
        'err.message',
        'err.stack'
      ],
      // Path-aware censor: the message/stack paths are free-text that we want
      // to keep readable, so we scrub only inline `Bearer <token>` material
      // from them; every other matched path (credentials, auth headers) is
      // redacted wholesale exactly as before (preserving prior behavior).
      censor: (value: unknown, path: string[]): unknown => {
        const leaf = path[path.length - 1];
        if ((leaf === 'message' || leaf === 'stack') && typeof value === 'string') {
          return value.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
        }
        return '[REDACTED]';
      }
    }
  };
  
  // Production logging optimizations
  if (config.environment === 'production') {
    pinoConfig.level = config.level === 'debug' ? 'info' : config.level;
    pinoConfig.serializers = {
      req: (req) => ({
        method: req.method,
        url: req.url,
        headers: {
          'user-agent': req.headers['user-agent'],
          'content-type': req.headers['content-type'],
          'mcp-session-id': req.headers['mcp-session-id'] ? '[REDACTED]' : undefined
        },
        remoteAddress: req.remoteAddress,
        remotePort: req.remotePort
      }),
      res: (res) => ({
        statusCode: res.statusCode,
        headers: {
          'content-type': res.getHeader('content-type'),
          'content-length': res.getHeader('content-length')
        }
      }),
      err: pino.stdSerializers.err
    };
  }
  
  return pino(pinoConfig);
};

/**
 * Levels the log sampler accepts. Narrowed deliberately to the burst-prone
 * reject/error paths that route through the sampler — info/debug lifecycle
 * lines are demoted (and suppressed in prod), and fatal is the crash path
 * handled separately. A narrow union turns an accidental sampledLog(..,'info',..)
 * into a compile error rather than a silent mis-level.
 */
export type SampledLevel = 'warn' | 'error';

/**
 * The fixed, closed vocabulary of sampler keys. Typing the sampler's `key`
 * parameter to this union (rather than `string`) enforces at COMPILE TIME that
 * `stateByKey` can only ever hold these bounded entries — a future caller that
 * passes a dynamic/interpolated key (e.g. `session-${sessionId}`) becomes a type
 * error instead of silently reintroducing an unbounded-Map growth leak, the
 * exact defect class this whole fix removes. To add a key, add it here.
 */
export type SamplerKey =
  | 'session-not-active'
  | 'session-not-found'
  | 'invalid-mcp-request'
  | 'session-capacity'
  | 'transport-error'
  | 'uncaught-recoverable';

/**
 * A keyed log sampler: emit at most `maxPerSec` lines per key per rolling
 * second, suppressing the rest, and flush a single "+N suppressed" summary
 * line per key at most once per `summaryMs`.
 */
export type LogSampler = (key: SamplerKey, level: SampledLevel, obj: object, msg: string) => void;

interface SamplerOptions {
  maxPerSec?: number;
  summaryMs?: number;
}

interface SamplerKeyState {
  windowStart: number;   // start of the current rolling-second window
  count: number;         // lines emitted in the current window
  suppressed: number;    // lines dropped since the last summary flush
  lastSummaryAt: number; // when the last suppression summary was emitted
}

/**
 * Create a dependency-free, in-process token-bucket log sampler.
 *
 * Defends the error/reject log path against a reconnect/churn storm: under H1
 * every rejected attempt would otherwise log one line, sailing past the HTTP
 * rate limiter (which is configured with skipFailedRequests:true and therefore
 * does NOT throttle failed requests) and tripping Railway's 500 logs/sec cap.
 * A per-second cap per key bounds output regardless of input rate.
 *
 * Semantics (see docs/architecture/mcp-log-flood-fix-design.md §4.5):
 * - Rolling-second window per key: while `count < maxPerSec`, emit and
 *   increment; otherwise increment a per-key `suppressed` counter.
 * - First line of each fresh second always emits (count resets to 0), so a
 *   single isolated rejection is never hidden.
 * - Once per `summaryMs` per key, if anything was suppressed, emit ONE summary
 *   line at the same level reporting the suppressed count, then reset it. The
 *   summary is emitted directly (unconditional — it is already bounded to ≤1
 *   per summaryMs per key) and is evaluated at the TOP of each call so its
 *   count reflects suppression accrued BEFORE the current line.
 * - Lazy flush (no setInterval): a background timer would itself be an
 *   uncleared handle — the exact orphan-interval class of defect this fix
 *   removes elsewhere. Under a storm the next call is immediate; in a quiet
 *   tail the residual count is small by definition.
 *
 * Knobs are read once at construction, env-overridable, with safe defaults so
 * no config change is required to deploy.
 *
 * @param logger - the Pino logger to emit through (not wrapped or replaced)
 * @param options - optional overrides for the per-second cap and summary cadence
 * @returns a `sampledLog(key, level, obj, msg)` function
 */
export const createLogSampler = (logger: pino.Logger, options: SamplerOptions = {}): LogSampler => {
  const maxPerSec = options.maxPerSec
    ?? (Number(process.env.LOG_SAMPLE_MAX_PER_SEC) || 5);
  const summaryMs = options.summaryMs
    ?? (Number(process.env.LOG_SAMPLE_SUMMARY_MS) || 10000);

  const WINDOW_MS = 1000;
  const stateByKey = new Map<SamplerKey, SamplerKeyState>();

  return (key: SamplerKey, level: SampledLevel, obj: object, msg: string): void => {
    const now = Date.now();

    let state = stateByKey.get(key);
    if (!state) {
      state = { windowStart: now, count: 0, suppressed: 0, lastSummaryAt: now };
      stateByKey.set(key, state);
    }

    // Flush a suppression summary first, so its count reflects what was
    // suppressed BEFORE the current line is considered.
    if (state.suppressed > 0 && now - state.lastSummaryAt >= summaryMs) {
      logger[level](
        { key, suppressed: state.suppressed, windowMs: summaryMs },
        `Suppressed ${state.suppressed} repeated ${key} log lines`
      );
      state.suppressed = 0;
      state.lastSummaryAt = now;
    }

    // Roll the per-second window forward.
    if (now - state.windowStart >= WINDOW_MS) {
      state.windowStart = now;
      state.count = 0;
    }

    if (state.count < maxPerSec) {
      state.count++;
      logger[level](obj, msg);
    } else {
      state.suppressed++;
    }
  };
};

// Request logging middleware
export const createRequestLogger = (logger: pino.Logger) => {
  return (req: Request, res: Response, next: NextFunction) => {
    const startTime = Date.now();
    
    // Generate request ID for correlation
    const requestId = randomUUID();
    req.headers['x-request-id'] = requestId;
    res.setHeader('X-Request-Id', requestId);
    
    // Log request start
    logger.info({
      req,
      requestId,
      event: 'request_start',
      mcpMethod: req.body?.method,
      mcpId: req.body?.id
    }, 'HTTP Request Started');
    
    // Log request completion
    res.on('finish', () => {
      const duration = Date.now() - startTime;
      
      const logLevel = res.statusCode >= 500 ? 'error' : 
                      res.statusCode >= 400 ? 'warn' : 'info';
      
      logger[logLevel]({
        req,
        res,
        requestId,
        duration,
        event: 'request_complete',
        mcpMethod: req.body?.method,
        mcpId: req.body?.id
      }, 'HTTP Request Completed');
    });
    
    // Log request errors
    res.on('error', (error) => {
      logger.error({
        req,
        res,
        requestId,
        error,
        event: 'request_error'
      }, 'HTTP Request Error');
    });
    
    next();
  };
};

// Error logging middleware
export const createErrorLogger = (logger: pino.Logger) => {
  return (error: Error, req: Request, res: Response, next: NextFunction) => {
    const requestId = req.headers['x-request-id'] as string;
    
    logger.error({
      req,
      res,
      requestId,
      error: {
        name: error.name,
        message: error.message,
        stack: error.stack
      },
      event: 'error_handler'
    }, 'Unhandled Request Error');
    
    next(error);
  };
};

// MCP-specific logging helpers
export const logMCPRequest = (logger: pino.Logger, req: Request, sessionId?: string) => {
  const requestId = req.headers['x-request-id'] as string;
  
  logger.info({
    requestId,
    sessionId,
    mcpMethod: req.body?.method,
    mcpId: req.body?.id,
    mcpParams: req.body?.params ? Object.keys(req.body.params) : undefined,
    event: 'mcp_request'
  }, `MCP Request: ${req.body?.method || 'unknown'}`);
};

export const logMCPResponse = (logger: pino.Logger, req: Request, response: any, sessionId?: string, duration?: number) => {
  const requestId = req.headers['x-request-id'] as string;
  
  logger.info({
    requestId,
    sessionId,
    mcpMethod: req.body?.method,
    mcpId: req.body?.id,
    responseSize: response ? JSON.stringify(response).length : 0,
    isError: response?.error ? true : false,
    duration,
    event: 'mcp_response'
  }, `MCP Response: ${req.body?.method || 'unknown'}`);
};

export const logSessionEvent = (logger: pino.Logger, event: string, sessionId: string, details?: any) => {
  logger.info({
    sessionId,
    event: 'session_event',
    sessionEvent: event,
    ...details
  }, `Session ${event}: ${sessionId}`);
};

export const logAuthEvent = (logger: pino.Logger, event: string, userId?: string, details?: any) => {
  logger.info({
    userId,
    event: 'auth_event',
    authEvent: event,
    ...details
  }, `Auth ${event}: ${userId || 'anonymous'}`);
};

export const logHubSpotAPICall = (logger: pino.Logger, method: string, endpoint: string, duration: number, statusCode?: number, error?: Error) => {
  const logLevel = error || (statusCode && statusCode >= 400) ? 'error' : 'info';
  
  logger[logLevel]({
    hubspotMethod: method,
    hubspotEndpoint: endpoint,
    duration,
    statusCode,
    error: error ? {
      name: error.name,
      message: error.message
    } : undefined,
    event: 'hubspot_api_call'
  }, `HubSpot API: ${method} ${endpoint}`);
};