// The dashboard's modules, handed to main.js. main.js is a plain script that calls these by name, so
// each one is put on the window. index.html loads this file before main.js, and both are deferred:
// deferred scripts run in page order, so the names are there when main.js starts.
import { formatPrice, modelPriceNotes, modelMoveNote } from './model-prices.js';
import { fillModelSelect, fillFallbackSelect } from './model-pickers.js';

Object.assign(window, { formatPrice, modelPriceNotes, modelMoveNote, fillModelSelect, fillFallbackSelect });
