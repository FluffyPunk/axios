'use strict';

import utils from '../utils.js';
import buildURL from '../helpers/buildURL.js';
import InterceptorManager from './InterceptorManager.js';
import dispatchRequest from './dispatchRequest.js';
import assertValidRequestUrl from './assertValidRequestUrl.js';
import adapters from '../adapters/adapters.js';
import defaults from '../defaults/index.js';
import mergeConfig from './mergeConfig.js';
import buildFullPath from './buildFullPath.js';
import methodList from './methodList.js';
import validator from '../helpers/validator.js';
import AxiosHeaders from './AxiosHeaders.js';
import transitionalDefaults from '../defaults/transitional.js';
import { getCauseStackIndex } from './AxiosError.js';

const validators = validator.validators;

// Recognize header maps without consuming objects intended as literal values.
// AxiosHeaders from other builds share a brand and header-container interface,
// but not constructor identity. A tag and toJSON alone can describe a literal.
const isHeadersBucket = (value) => {
  if (value == null || utils.isPlainObject(value) || value instanceof AxiosHeaders) {
    return true;
  }

  try {
    return (
      utils.isObject(value) &&
      utils.getSafeProp(value, Symbol.toStringTag) === 'AxiosHeaders' &&
      [
        'toJSON',
        'set',
        'get',
        'has',
        'delete',
        'clear',
        'normalize',
        'concat',
        'toString',
        Symbol.iterator,
      ].every((method) => utils.isFunction(utils.getSafeProp(value, method)))
    );
  } catch (e) {
    // A failed optional brand probe must not prevent literal header serialization.
    return false;
  }
};

/**
 * Remove the first ("Error: ...") line of a captured stack trace.
 *
 * @param {*} traceStack The `stack` of a freshly captured trace
 *
 * @returns {string} The frames only, or '' when the trace has no frames
 */
const stripTraceHeader = (traceStack) => {
  if (typeof traceStack !== 'string') {
    return '';
  }

  const firstNewlineIndex = traceStack.indexOf('\n');

  return firstNewlineIndex === -1 ? '' : traceStack.slice(firstNewlineIndex + 1);
};

/**
 * Return the part of the caller frames used to detect that an error stack
 * already ends with them: everything after the 2 top frames when available,
 * otherwise the full frames.
 *
 * @param {string} callerFrames
 *
 * @returns {string}
 */
const getDuplicateCheckSuffix = (callerFrames) => {
  const firstNewlineIndex = callerFrames.indexOf('\n');
  const secondNewlineIndex =
    firstNewlineIndex === -1 ? -1 : callerFrames.indexOf('\n', firstNewlineIndex + 1);

  return secondNewlineIndex === -1 ? callerFrames : callerFrames.slice(secondNewlineIndex + 1);
};

/**
 * Add the frames of the code that called `axios.request()` to an error stack,
 * so async failures still show where the request was made.
 *
 * @param {Error} err The error the request was rejected with
 * @param {*} callerTraceStack The `stack` of a trace captured in `request()`
 *
 * @returns {void}
 */
const appendCallerFrames = (err, callerTraceStack) => {
  const callerFrames = stripTraceHeader(callerTraceStack);

  if (!err.stack) {
    err.stack = callerFrames;
    return;
  }

  if (!callerFrames) {
    return;
  }

  // `AxiosError.from()` may have already inlined the wrapped error's
  // stack under a `Caused by:` marker. Keep the reconstructed caller
  // frames ahead of that marker so stack-only reporters do not read
  // them as part of the low-level cause.
  const currentStack = String(err.stack);
  const causeIndex = getCauseStackIndex(err, currentStack);
  const stackHead = causeIndex === -1 ? currentStack : currentStack.slice(0, causeIndex);
  const causeSection = causeIndex === -1 ? '' : currentStack.slice(causeIndex);

  if (!stackHead.endsWith(getDuplicateCheckSuffix(callerFrames))) {
    err.stack = stackHead + '\n' + callerFrames + causeSection;
  }
};

/**
 * Support `axios(url[, config])` as well as `axios(config)`.
 * Note: a config object passed next to a url string gets its `url` set.
 *
 * @param {String|Object} configOrUrl
 * @param {?Object} config
 *
 * @returns {Object} The request config before merging with instance defaults
 */
const normalizeRequestArgs = (configOrUrl, config) => {
  if (typeof configOrUrl === 'string') {
    /*eslint no-param-reassign:0*/
    config = config || {};
    config.url = configOrUrl;
    return config;
  }

  return configOrUrl || {};
};

/**
 * Validate `transitional` and `paramsSerializer`; a serializer function is
 * normalized to `{ serialize }`.
 *
 * @param {Object} config The merged request config (modified in place)
 *
 * @returns {void}
 */
const assertRequestOptions = (config) => {
  const { transitional, paramsSerializer } = config;

  if (transitional !== undefined) {
    validator.assertOptions(
      transitional,
      {
        silentJSONParsing: validators.transitional(validators.boolean),
        forcedJSONParsing: validators.transitional(validators.boolean),
        clarifyTimeoutError: validators.transitional(validators.boolean),
        legacyInterceptorReqResOrdering: validators.transitional(validators.boolean),
        advertiseZstdAcceptEncoding: validators.transitional(validators.boolean),
        validateStatusUndefinedResolves: validators.transitional(validators.boolean),
        encodeBasicAuthUsername: validators.transitional(validators.boolean),
      },
      false
    );
  }

  if (paramsSerializer == null) {
    return;
  }

  if (utils.isFunction(paramsSerializer)) {
    config.paramsSerializer = {
      serialize: paramsSerializer,
    };
    return;
  }

  validator.assertOptions(
    paramsSerializer,
    {
      encode: validators.function,
      serialize: validators.function,
    },
    true
  );
};

/**
 * Set `config.allowAbsoluteUrls`: request value, then instance default, then `true`.
 *
 * @param {Object} config The merged request config (modified in place)
 * @param {Object} instanceDefaults
 *
 * @returns {void}
 */
const resolveAllowAbsoluteUrls = (config, instanceDefaults) => {
  if (config.allowAbsoluteUrls !== undefined) {
    return;
  }

  const hasInstanceDefault =
    utils.hasOwnProp(instanceDefaults, 'allowAbsoluteUrls') &&
    instanceDefaults.allowAbsoluteUrls !== undefined;

  config.allowAbsoluteUrls = hasInstanceDefault ? instanceDefaults.allowAbsoluteUrls : true;
};

/**
 * Warn about common misspellings of config option names.
 *
 * @param {Object} config
 *
 * @returns {void}
 */
const warnMisspelledOptions = (config) => {
  validator.assertOptions(
    config,
    {
      baseUrl: validators.spelling('baseURL'),
      withXsrfToken: validators.spelling('withXSRFToken'),
    },
    true
  );
};

/**
 * @param {Object} config The merged request config
 * @param {Object} instanceDefaults
 *
 * @returns {string} The lower-cased HTTP method, `get` by default
 */
const resolveMethod = (config, instanceDefaults) =>
  (
    utils.getSafeProp(config, 'method') ||
    utils.getSafeProp(instanceDefaults, 'method') ||
    'get'
  ).toLowerCase();

/**
 * Flatten header defaults without consuming literal method-named headers:
 * `headers.common` and `headers[method]` buckets are merged under the
 * request's own headers, and every method bucket is removed.
 *
 * @param {?Object} headers The merged `config.headers` (method buckets are deleted from it)
 * @param {string} method The lower-cased request method
 *
 * @returns {AxiosHeaders}
 */
const flattenHeaders = (headers, method) => {
  const commonHeaders = utils.getSafeProp(headers, 'common');
  const methodHeaders = utils.getSafeProp(headers, method);
  const contextHeaders =
    headers &&
    utils.merge(
      isHeadersBucket(commonHeaders) ? commonHeaders : undefined,
      isHeadersBucket(methodHeaders) ? methodHeaders : undefined
    );

  headers &&
    utils.forEach(methodList.concat('common'), (name) => {
      if (isHeadersBucket(utils.getSafeProp(headers, name))) {
        delete headers[name];
      }
    });

  return AxiosHeaders.concat(contextHeaders, headers);
};

/**
 * Collect the request interceptors that apply to this request, skipping those
 * whose `runWhen` returns false. They run last-registered-first unless
 * `transitional.legacyInterceptorReqResOrdering` is false.
 *
 * @param {InterceptorManager} manager
 * @param {Object} config The prepared request config
 *
 * @returns {{chain: Array<Function|null>, synchronous: boolean}} Flat [fulfilled, rejected, ...]
 * pairs and whether every collected interceptor is synchronous
 */
const collectRequestInterceptors = (manager, config) => {
  const chain = [];
  let synchronous = true;

  manager.forEach(function collectRequestInterceptor(interceptor) {
    const skippedByRunWhen =
      typeof interceptor.runWhen === 'function' && interceptor.runWhen(config) === false;

    if (skippedByRunWhen) {
      return;
    }

    synchronous = synchronous && interceptor.synchronous;

    const transitional = config.transitional || transitionalDefaults;
    const legacyInterceptorReqResOrdering =
      transitional && transitional.legacyInterceptorReqResOrdering;

    if (legacyInterceptorReqResOrdering) {
      chain.unshift(interceptor.fulfilled, interceptor.rejected);
    } else {
      chain.push(interceptor.fulfilled, interceptor.rejected);
    }
  });

  return { chain, synchronous };
};

/**
 * @param {InterceptorManager} manager
 *
 * @returns {Array<Function|null>} Flat [fulfilled, rejected, ...] pairs, first-registered-first
 */
const collectResponseInterceptors = (manager) => {
  const chain = [];

  manager.forEach(function collectResponseInterceptor(interceptor) {
    chain.push(interceptor.fulfilled, interceptor.rejected);
  });

  return chain;
};

/**
 * Attach flat [fulfilled, rejected, ...] handler pairs to a promise in order.
 *
 * @param {Promise} promise
 * @param {Array<Function|null|undefined>} handlers
 *
 * @returns {Promise}
 */
const chainHandlers = (promise, handlers) => {
  for (let i = 0; i < handlers.length; i += 2) {
    promise = promise.then(handlers[i], handlers[i + 1]);
  }

  return promise;
};

/**
 * Dispatch the request, turning a synchronous throw into a rejected promise.
 *
 * @param {Axios} axios
 * @param {Object} config
 *
 * @returns {Promise}
 */
const dispatchSafely = (axios, config) => {
  try {
    return dispatchRequest.call(axios, config);
  } catch (error) {
    return Promise.reject(error);
  }
};

/**
 * Handle an error thrown by a synchronous request interceptor with the
 * `onRejected` handler of the same interceptor. The remaining interceptors are
 * skipped; unless `onRejected` throws, the request is dispatched with the
 * config from before the failing interceptor.
 *
 * @param {Axios} axios
 * @param {*} error
 * @param {?Function} onRejected
 * @param {Object} config
 *
 * @returns {Promise}
 */
const recoverFromSyncInterceptorError = (axios, error, onRejected, config) => {
  if (!onRejected) {
    return Promise.reject(error);
  }

  try {
    const rejectedResult = onRejected.call(axios, error);

    if (utils.isThenable(rejectedResult)) {
      return Promise.resolve(rejectedResult).then(() => dispatchRequest.call(axios, config));
    }
  } catch (rejectedError) {
    return Promise.reject(rejectedError);
  }

  return dispatchSafely(axios, config);
};

/**
 * Run synchronous request interceptors without promise wrapping, then dispatch.
 *
 * @param {Axios} axios
 * @param {Object} config
 * @param {Array<Function|null>} requestInterceptorChain
 *
 * @returns {Promise}
 */
const dispatchThroughSyncInterceptors = (axios, config, requestInterceptorChain) => {
  let newConfig = config;

  for (let i = 0; i < requestInterceptorChain.length; i += 2) {
    const onFulfilled = requestInterceptorChain[i];
    const onRejected = requestInterceptorChain[i + 1];

    try {
      newConfig = onFulfilled ? onFulfilled(newConfig) : newConfig;
    } catch (error) {
      return recoverFromSyncInterceptorError(axios, error, onRejected, newConfig);
    }
  }

  return dispatchSafely(axios, newConfig);
};

/**
 * Create a new instance of Axios
 *
 * @param {Object} instanceConfig The default config for the instance
 *
 * @return {Axios} A new instance of Axios
 */
class Axios {
  constructor(instanceConfig) {
    this.defaults = instanceConfig || {};
    this.interceptors = {
      request: new InterceptorManager(),
      response: new InterceptorManager(),
    };
  }

  /**
   * Dispatch a request
   *
   * @param {String|Object} configOrUrl The config specific for this request (merged with this.defaults)
   * @param {?Object} config
   *
   * @returns {Promise} The Promise to be fulfilled
   */
  async request(configOrUrl, config) {
    try {
      return await this._request(configOrUrl, config);
    } catch (err) {
      if (err instanceof Error) {
        try {
          let callerTrace = {};

          Error.captureStackTrace
            ? Error.captureStackTrace(callerTrace)
            : (callerTrace = new Error());

          appendCallerFrames(err, callerTrace.stack);
        } catch (e) {
          // Ignore failures from custom stack hooks or un-writable stack properties.
        }
      }

      throw err;
    }
  }

  _request(configOrUrl, config) {
    config = mergeConfig(this.defaults, normalizeRequestArgs(configOrUrl, config));

    const { headers } = config;

    assertRequestOptions(config);
    resolveAllowAbsoluteUrls(config, this.defaults);
    warnMisspelledOptions(config);
    config.method = resolveMethod(config, this.defaults);

    config.headers = flattenHeaders(headers, config.method);

    const request = collectRequestInterceptors(this.interceptors.request, config);
    const responseInterceptorChain = collectResponseInterceptors(this.interceptors.response);

    if (!request.synchronous) {
      return chainHandlers(Promise.resolve(config), [
        ...request.chain,
        dispatchRequest.bind(this),
        undefined,
        ...responseInterceptorChain,
      ]);
    }

    const promise = dispatchThroughSyncInterceptors(this, config, request.chain);

    return chainHandlers(promise, responseInterceptorChain);
  }

  getUri(config) {
    config = mergeConfig(this.defaults, config);
    assertValidRequestUrl(config, () =>
      adapters.getAdapter(config.adapter || defaults.adapter, config)
    );
    const fullPath = buildFullPath(config.baseURL, config.url, config.allowAbsoluteUrls, config);
    return buildURL(fullPath, config.params, config.paramsSerializer);
  }
}

// Provide aliases for supported request methods
utils.forEach(['delete', 'get', 'head', 'options'], function forEachMethodNoData(method) {
  /*eslint func-names:0*/
  Axios.prototype[method] = async function (url, config) {
    const ownData = config && utils.hasOwnProp(config, 'data') ? config.data : undefined;

    return this.request(mergeConfig(config || {}, { method, url, data: ownData }));
  };
});

utils.forEach(['post', 'put', 'patch', 'query'], function forEachMethodWithData(method) {
  function generateHTTPMethod(isForm) {
    return async function httpMethod(url, data, config) {
      const formHeaders = isForm ? { 'Content-Type': 'multipart/form-data' } : {};

      return this.request(mergeConfig(config || {}, { method, headers: formHeaders, url, data }));
    };
  }

  Axios.prototype[method] = generateHTTPMethod();

  // QUERY is a safe/idempotent read method; multipart form bodies don't fit
  // its semantics, so no queryForm shorthand is generated.
  if (method !== 'query') {
    Axios.prototype[method + 'Form'] = generateHTTPMethod(true);
  }
});

export default Axios;
