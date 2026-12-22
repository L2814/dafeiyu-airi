/* Recovered from the pre-cleanup renderer bundle (//#region preserved source). */
import { defineInvoke } from "@moeru/eventa";
import { errorMessageFrom } from "@moeru/std";
import { useNow } from "@vueuse/core";
import { nanoid } from "nanoid/non-secure";
import { createVNode, nextTick, computed, reactive, Fragment, createTextVNode, ref, shallowRef, watchEffect, watch, defineComponent, onScopeDispose } from "vue";
import { useI18n } from "vue-i18n";
import { number, string, record, array } from "valibot";
import { getSpeechBusContext, voiceGetTurns, voiceInterrupt, voiceMessageDropped } from "../../../../services/speech/bus";
import { formatClockDuration } from "../../../../utils/clock-duration";
import { useHearingStore } from "../../../../stores/modules/hearing";
import { hushOwnVoiceForRecording } from "../../../../stores/modules/voice-hush";
import { useVoiceControlsStore } from "../../../../stores/voice-controls";

var t = {
	207: (e, t, n) => {
		e.exports = n(452);
	},
	452: (e) => {
		var t = function(e) {
			var t, n = Object.prototype, r = n.hasOwnProperty, o = "function" == typeof Symbol ? Symbol : {}, a = o.iterator || "@@iterator", i = o.asyncIterator || "@@asyncIterator", c = o.toStringTag || "@@toStringTag";
			function l(e, t, n) {
				return Object.defineProperty(e, t, {
					value: n,
					enumerable: !0,
					configurable: !0,
					writable: !0
				}), e[t];
			}
			try {
				l({}, "");
			} catch (e) {
				l = function(e, t, n) {
					return e[t] = n;
				};
			}
			function u(e, t, n, r) {
				var o = t && t.prototype instanceof y ? t : y, a = Object.create(o.prototype);
				return a._invoke = function(e, t, n) {
					var r = s;
					return function(o, a) {
						if (r === f) throw new Error("Generator is already running");
						if (r === p) {
							if ("throw" === o) throw a;
							return P();
						}
						for (n.method = o, n.arg = a;;) {
							var i = n.delegate;
							if (i) {
								var c = j(i, n);
								if (c) {
									if (c === v) continue;
									return c;
								}
							}
							if ("next" === n.method) n.sent = n._sent = n.arg;
							else if ("throw" === n.method) {
								if (r === s) throw r = p, n.arg;
								n.dispatchException(n.arg);
							} else "return" === n.method && n.abrupt("return", n.arg);
							r = f;
							var l = d(e, t, n);
							if ("normal" === l.type) {
								if (r = n.done ? p : h, l.arg === v) continue;
								return {
									value: l.arg,
									done: n.done
								};
							}
							"throw" === l.type && (r = p, n.method = "throw", n.arg = l.arg);
						}
					};
				}(e, n, new V(r || [])), a;
			}
			function d(e, t, n) {
				try {
					return {
						type: "normal",
						arg: e.call(t, n)
					};
				} catch (e) {
					return {
						type: "throw",
						arg: e
					};
				}
			}
			e.wrap = u;
			var s = "suspendedStart", h = "suspendedYield", f = "executing", p = "completed", v = {};
			function y() {}
			function g() {}
			function m() {}
			var b = {};
			l(b, a, (function() {
				return this;
			}));
			var w = Object.getPrototypeOf, N = w && w(w(L([])));
			N && N !== n && r.call(N, a) && (b = N);
			var k = m.prototype = y.prototype = Object.create(b);
			function C(e) {
				[
					"next",
					"throw",
					"return"
				].forEach((function(t) {
					l(e, t, (function(e) {
						return this._invoke(t, e);
					}));
				}));
			}
			function x(e, t) {
				function n(o, a, i, c) {
					var l = d(e[o], e, a);
					if ("throw" !== l.type) {
						var u = l.arg, s = u.value;
						return s && "object" == typeof s && r.call(s, "__await") ? t.resolve(s.__await).then((function(e) {
							n("next", e, i, c);
						}), (function(e) {
							n("throw", e, i, c);
						})) : t.resolve(s).then((function(e) {
							u.value = e, i(u);
						}), (function(e) {
							return n("throw", e, i, c);
						}));
					}
					c(l.arg);
				}
				var o;
				this._invoke = function(e, r) {
					function a() {
						return new t((function(t, o) {
							n(e, r, t, o);
						}));
					}
					return o = o ? o.then(a, a) : a();
				};
			}
			function j(e, n) {
				var r = e.iterator[n.method];
				if (r === t) {
					if (n.delegate = null, "throw" === n.method) {
						if (e.iterator.return && (n.method = "return", n.arg = t, j(e, n), "throw" === n.method)) return v;
						n.method = "throw", n.arg = /* @__PURE__ */ new TypeError("The iterator does not provide a 'throw' method");
					}
					return v;
				}
				var o = d(r, e.iterator, n.arg);
				if ("throw" === o.type) return n.method = "throw", n.arg = o.arg, n.delegate = null, v;
				var a = o.arg;
				return a ? a.done ? (n[e.resultName] = a.value, n.next = e.nextLoc, "return" !== n.method && (n.method = "next", n.arg = t), n.delegate = null, v) : a : (n.method = "throw", n.arg = /* @__PURE__ */ new TypeError("iterator result is not an object"), n.delegate = null, v);
			}
			function S(e) {
				var t = { tryLoc: e[0] };
				1 in e && (t.catchLoc = e[1]), 2 in e && (t.finallyLoc = e[2], t.afterLoc = e[3]), this.tryEntries.push(t);
			}
			function O(e) {
				var t = e.completion || {};
				t.type = "normal", delete t.arg, e.completion = t;
			}
			function V(e) {
				this.tryEntries = [{ tryLoc: "root" }], e.forEach(S, this), this.reset(!0);
			}
			function L(e) {
				if (e) {
					var n = e[a];
					if (n) return n.call(e);
					if ("function" == typeof e.next) return e;
					if (!isNaN(e.length)) {
						var o = -1, i = function n() {
							for (; ++o < e.length;) if (r.call(e, o)) return n.value = e[o], n.done = !1, n;
							return n.value = t, n.done = !0, n;
						};
						return i.next = i;
					}
				}
				return { next: P };
			}
			function P() {
				return {
					value: t,
					done: !0
				};
			}
			return g.prototype = m, l(k, "constructor", m), l(m, "constructor", g), g.displayName = l(m, c, "GeneratorFunction"), e.isGeneratorFunction = function(e) {
				var t = "function" == typeof e && e.constructor;
				return !!t && (t === g || "GeneratorFunction" === (t.displayName || t.name));
			}, e.mark = function(e) {
				return Object.setPrototypeOf ? Object.setPrototypeOf(e, m) : (e.__proto__ = m, l(e, c, "GeneratorFunction")), e.prototype = Object.create(k), e;
			}, e.awrap = function(e) {
				return { __await: e };
			}, C(x.prototype), l(x.prototype, i, (function() {
				return this;
			})), e.AsyncIterator = x, e.async = function(t, n, r, o, a) {
				void 0 === a && (a = Promise);
				var i = new x(u(t, n, r, o), a);
				return e.isGeneratorFunction(n) ? i : i.next().then((function(e) {
					return e.done ? e.value : i.next();
				}));
			}, C(k), l(k, c, "Generator"), l(k, a, (function() {
				return this;
			})), l(k, "toString", (function() {
				return "[object Generator]";
			})), e.keys = function(e) {
				var t = [];
				for (var n in e) t.push(n);
				return t.reverse(), function n() {
					for (; t.length;) {
						var r = t.pop();
						if (r in e) return n.value = r, n.done = !1, n;
					}
					return n.done = !0, n;
				};
			}, e.values = L, V.prototype = {
				constructor: V,
				reset: function(e) {
					if (this.prev = 0, this.next = 0, this.sent = this._sent = t, this.done = !1, this.delegate = null, this.method = "next", this.arg = t, this.tryEntries.forEach(O), !e) for (var n in this) "t" === n.charAt(0) && r.call(this, n) && !isNaN(+n.slice(1)) && (this[n] = t);
				},
				stop: function() {
					this.done = !0;
					var e = this.tryEntries[0].completion;
					if ("throw" === e.type) throw e.arg;
					return this.rval;
				},
				dispatchException: function(e) {
					if (this.done) throw e;
					var n = this;
					function o(r, o) {
						return c.type = "throw", c.arg = e, n.next = r, o && (n.method = "next", n.arg = t), !!o;
					}
					for (var a = this.tryEntries.length - 1; a >= 0; --a) {
						var i = this.tryEntries[a], c = i.completion;
						if ("root" === i.tryLoc) return o("end");
						if (i.tryLoc <= this.prev) {
							var l = r.call(i, "catchLoc"), u = r.call(i, "finallyLoc");
							if (l && u) {
								if (this.prev < i.catchLoc) return o(i.catchLoc, !0);
								if (this.prev < i.finallyLoc) return o(i.finallyLoc);
							} else if (l) {
								if (this.prev < i.catchLoc) return o(i.catchLoc, !0);
							} else {
								if (!u) throw new Error("try statement without catch or finally");
								if (this.prev < i.finallyLoc) return o(i.finallyLoc);
							}
						}
					}
				},
				abrupt: function(e, t) {
					for (var n = this.tryEntries.length - 1; n >= 0; --n) {
						var o = this.tryEntries[n];
						if (o.tryLoc <= this.prev && r.call(o, "finallyLoc") && this.prev < o.finallyLoc) {
							var a = o;
							break;
						}
					}
					a && ("break" === e || "continue" === e) && a.tryLoc <= t && t <= a.finallyLoc && (a = null);
					var i = a ? a.completion : {};
					return i.type = e, i.arg = t, a ? (this.method = "next", this.next = a.finallyLoc, v) : this.complete(i);
				},
				complete: function(e, t) {
					if ("throw" === e.type) throw e.arg;
					return "break" === e.type || "continue" === e.type ? this.next = e.arg : "return" === e.type ? (this.rval = this.arg = e.arg, this.method = "return", this.next = "end") : "normal" === e.type && t && (this.next = t), v;
				},
				finish: function(e) {
					for (var t = this.tryEntries.length - 1; t >= 0; --t) {
						var n = this.tryEntries[t];
						if (n.finallyLoc === e) return this.complete(n.completion, n.afterLoc), O(n), v;
					}
				},
				catch: function(e) {
					for (var t = this.tryEntries.length - 1; t >= 0; --t) {
						var n = this.tryEntries[t];
						if (n.tryLoc === e) {
							var r = n.completion;
							if ("throw" === r.type) {
								var o = r.arg;
								O(n);
							}
							return o;
						}
					}
					throw new Error("illegal catch attempt");
				},
				delegateYield: function(e, n, r) {
					return this.delegate = {
						iterator: L(e),
						resultName: n,
						nextLoc: r
					}, "next" === this.method && (this.arg = t), v;
				}
			}, e;
		}(e.exports);
		try {
			regeneratorRuntime = t;
		} catch (e) {
			"object" == typeof globalThis ? globalThis.regeneratorRuntime = t : Function("r", "regeneratorRuntime = r")(t);
		}
	}
};
var n = {};
function r(e) {
	var o = n[e];
	if (void 0 !== o) return o.exports;
	var a = n[e] = { exports: {} };
	return t[e](a, a.exports, r), a.exports;
}
r.n = (e) => {
	var t = e && e.__esModule ? () => e.default : () => e;
	return r.d(t, { a: t }), t;
}, r.d = (e, t) => {
	for (var n in t) r.o(t, n) && !r.o(e, n) && Object.defineProperty(e, n, {
		enumerable: !0,
		get: t[n]
	});
}, r.o = (e, t) => Object.prototype.hasOwnProperty.call(e, t);
var o = {};
function a(e, t) {
	(null == t || t > e.length) && (t = e.length);
	for (var n = 0, r = new Array(t); n < t; n++) r[n] = e[n];
	return r;
}
function i(e, t) {
	if (e) {
		if ("string" == typeof e) return a(e, t);
		var n = Object.prototype.toString.call(e).slice(8, -1);
		return "Object" === n && e.constructor && (n = e.constructor.name), "Map" === n || "Set" === n ? Array.from(e) : "Arguments" === n || /^(?:Ui|I)nt(?:8|16|32)(?:Clamped)?Array$/.test(n) ? a(e, t) : void 0;
	}
}
function c(e) {
	return function(e) {
		if (Array.isArray(e)) return a(e);
	}(e) || function(e) {
		if ("undefined" != typeof Symbol && null != e[Symbol.iterator] || null != e["@@iterator"]) return Array.from(e);
	}(e) || i(e) || function() {
		throw new TypeError("Invalid attempt to spread non-iterable instance.\nIn order to be iterable, non-array objects must have a [Symbol.iterator]() method.");
	}();
}
function l(e, t, n) {
	return t in e ? Object.defineProperty(e, t, {
		value: n,
		enumerable: !0,
		configurable: !0,
		writable: !0
	}) : e[t] = n, e;
}
r.d(o, { A: () => L });
var u = (f = {
	Fragment: () => Fragment,
	computed: () => computed,
	createTextVNode: () => createTextVNode,
	createVNode: () => createVNode,
	defineComponent: () => defineComponent,
	nextTick: () => nextTick,
	reactive: () => reactive,
	ref: () => ref,
	watch: () => watch,
	watchEffect: () => watchEffect
}, p = {}, r.d(p, f), p);
var d = (0, u.defineComponent)({
	props: {
		data: {
			required: !0,
			type: String
		},
		onClick: Function
	},
	render: function() {
		var e = this.data, t = this.onClick;
		return (0, u.createVNode)("span", {
			class: "vjs-tree-brackets",
			onClick: t
		}, [e]);
	}
});
var s = (0, u.defineComponent)({
	emits: ["change", "update:modelValue"],
	props: {
		checked: {
			type: Boolean,
			default: !1
		},
		isMultiple: Boolean,
		onChange: Function
	},
	setup: function(e, t) {
		var n = t.emit;
		return {
			uiType: (0, u.computed)((function() {
				return e.isMultiple ? "checkbox" : "radio";
			})),
			model: (0, u.computed)({
				get: function() {
					return e.checked;
				},
				set: function(e) {
					return n("update:modelValue", e);
				}
			})
		};
	},
	render: function() {
		var e = this.uiType, t = this.model, n = this.$emit;
		return (0, u.createVNode)("label", {
			class: ["vjs-check-controller", t ? "is-checked" : ""],
			onClick: function(e) {
				return e.stopPropagation();
			}
		}, [(0, u.createVNode)("span", { class: "vjs-check-controller-inner is-".concat(e) }, null), (0, u.createVNode)("input", {
			checked: t,
			class: "vjs-check-controller-original is-".concat(e),
			type: e,
			onChange: function() {
				return n("change", t);
			}
		}, null)]);
	}
});
var h = (0, u.defineComponent)({
	props: {
		nodeType: {
			required: !0,
			type: String
		},
		onClick: Function
	},
	render: function() {
		var e = this.nodeType, t = this.onClick, n = "objectStart" === e || "arrayStart" === e;
		return n || "objectCollapsed" === e || "arrayCollapsed" === e ? (0, u.createVNode)("span", {
			class: "vjs-carets vjs-carets-".concat(n ? "open" : "close"),
			onClick: t
		}, [(0, u.createVNode)("svg", {
			viewBox: "0 0 1024 1024",
			focusable: "false",
			"data-icon": "caret-down",
			width: "1em",
			height: "1em",
			fill: "currentColor",
			"aria-hidden": "true"
		}, [(0, u.createVNode)("path", { d: "M840.4 300H183.6c-19.7 0-30.7 20.8-18.5 35l328.4 380.8c9.4 10.9 27.5 10.9 37 0L858.9 335c12.2-14.2 1.2-35-18.5-35z" }, null)])]) : null;
	}
});
var f;
var p;
function v(e) {
	return v = "function" == typeof Symbol && "symbol" == typeof Symbol.iterator ? function(e) {
		return typeof e;
	} : function(e) {
		return e && "function" == typeof Symbol && e.constructor === Symbol && e !== Symbol.prototype ? "symbol" : typeof e;
	}, v(e);
}
function y(e) {
	return Object.prototype.toString.call(e).slice(8, -1).toLowerCase();
}
function g(e) {
	var t = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : "root", n = arguments.length > 2 && void 0 !== arguments[2] ? arguments[2] : 0, r = (arguments.length > 3 ? arguments[3] : void 0) || {}, o = r.key, a = r.index, i = r.type, c = void 0 === i ? "content" : i, l = r.showComma, u = void 0 !== l && l, d = r.length, s = void 0 === d ? 1 : d, h = y(e);
	if ("array" === h) {
		var f = m(e.map((function(e, r, o) {
			return g(e, "".concat(t, "[").concat(r, "]"), n + 1, {
				index: r,
				showComma: r !== o.length - 1,
				length: s,
				type: c
			});
		})));
		return [g("[", t, n, {
			showComma: !1,
			key: o,
			length: e.length,
			type: "arrayStart"
		})[0]].concat(f, g("]", t, n, {
			showComma: u,
			length: e.length,
			type: "arrayEnd"
		})[0]);
	}
	if ("object" === h) {
		var p = Object.keys(e), v = m(p.map((function(r, o, a) {
			return g(e[r], /^[a-zA-Z_]\w*$/.test(r) ? "".concat(t, ".").concat(r) : "".concat(t, "[\"").concat(r, "\"]"), n + 1, {
				key: r,
				showComma: o !== a.length - 1,
				length: s,
				type: c
			});
		})));
		return [g("{", t, n, {
			showComma: !1,
			key: o,
			index: a,
			length: p.length,
			type: "objectStart"
		})[0]].concat(v, g("}", t, n, {
			showComma: u,
			length: p.length,
			type: "objectEnd"
		})[0]);
	}
	return [{
		content: e,
		level: n,
		key: o,
		index: a,
		path: t,
		showComma: u,
		length: s,
		type: c
	}];
}
function m(e) {
	if ("function" == typeof Array.prototype.flat) return e.flat();
	for (var t = c(e), n = []; t.length;) {
		var r = t.shift();
		Array.isArray(r) ? t.unshift.apply(t, c(r)) : n.push(r);
	}
	return n;
}
function b(e) {
	var t = arguments.length > 1 && void 0 !== arguments[1] ? arguments[1] : /* @__PURE__ */ new WeakMap();
	if (null == e) return e;
	if (e instanceof Date) return new Date(e);
	if (e instanceof RegExp) return new RegExp(e);
	if ("object" !== v(e)) return e;
	if (t.get(e)) return t.get(e);
	if (Array.isArray(e)) {
		var n = e.map((function(e) {
			return b(e, t);
		}));
		return t.set(e, n), n;
	}
	var r = {};
	for (var o in e) r[o] = b(e[o], t);
	return t.set(e, r), r;
}
function w(e, t, n, r, o, a, i) {
	try {
		var c = e[a](i), l = c.value;
	} catch (e) {
		n(e);
		return;
	}
	c.done ? t(l) : Promise.resolve(l).then(r, o);
}
var N = r(207);
var k = r.n(N);
function C(e, t) {
	var n = Object.keys(e);
	if (Object.getOwnPropertySymbols) {
		var r = Object.getOwnPropertySymbols(e);
		t && (r = r.filter((function(t) {
			return Object.getOwnPropertyDescriptor(e, t).enumerable;
		}))), n.push.apply(n, r);
	}
	return n;
}
function x(e) {
	for (var t = 1; t < arguments.length; t++) {
		var n = null != arguments[t] ? arguments[t] : {};
		t % 2 ? C(Object(n), !0).forEach((function(t) {
			l(e, t, n[t]);
		})) : Object.getOwnPropertyDescriptors ? Object.defineProperties(e, Object.getOwnPropertyDescriptors(n)) : C(Object(n)).forEach((function(t) {
			Object.defineProperty(e, t, Object.getOwnPropertyDescriptor(n, t));
		}));
	}
	return e;
}
var j = {
	data: {
		type: [
			String,
			Number,
			Boolean,
			Array,
			Object
		],
		default: null
	},
	rootPath: {
		type: String,
		default: "root"
	},
	indent: {
		type: Number,
		default: 2
	},
	showLength: {
		type: Boolean,
		default: !1
	},
	showDoubleQuotes: {
		type: Boolean,
		default: !0
	},
	renderNodeKey: Function,
	renderNodeValue: Function,
	renderNodeActions: {
		type: [Boolean, Function],
		default: void 0
	},
	selectableType: String,
	showSelectController: {
		type: Boolean,
		default: !1
	},
	showLine: {
		type: Boolean,
		default: !0
	},
	showLineNumber: {
		type: Boolean,
		default: !1
	},
	selectOnClickNode: {
		type: Boolean,
		default: !0
	},
	nodeSelectable: {
		type: Function,
		default: function() {
			return !0;
		}
	},
	highlightSelectedNode: {
		type: Boolean,
		default: !0
	},
	showIcon: {
		type: Boolean,
		default: !1
	},
	theme: {
		type: String,
		default: "light"
	},
	showKeyValueSpace: {
		type: Boolean,
		default: !0
	},
	editable: {
		type: Boolean,
		default: !1
	},
	editableTrigger: {
		type: String,
		default: "click"
	},
	onNodeClick: { type: Function },
	onNodeMouseover: { type: Function },
	onBracketsClick: { type: Function },
	onIconClick: { type: Function },
	onValueChange: { type: Function }
};
var S = (0, u.defineComponent)({
	name: "TreeNode",
	props: x(x({}, j), {}, {
		node: {
			type: Object,
			required: !0
		},
		collapsed: Boolean,
		checked: Boolean,
		style: Object,
		onSelectedChange: { type: Function }
	}),
	emits: [
		"nodeClick",
		"nodeMouseover",
		"bracketsClick",
		"iconClick",
		"selectedChange",
		"valueChange"
	],
	setup: function(e, t) {
		var n = t.emit, r = (0, u.computed)((function() {
			return y(e.node.content);
		})), o = (0, u.computed)((function() {
			return "vjs-value vjs-value-".concat(r.value);
		})), a = (0, u.computed)((function() {
			return e.showDoubleQuotes ? "\"".concat(e.node.key, "\"") : e.node.key;
		})), i = (0, u.computed)((function() {
			return "multiple" === e.selectableType;
		})), c = (0, u.computed)((function() {
			return "single" === e.selectableType;
		})), f = (0, u.computed)((function() {
			return e.nodeSelectable(e.node) && (i.value || c.value);
		})), p = (0, u.reactive)({ editing: !1 }), v = function(t) {
			var r, o;
			n("valueChange", "null" === (o = null === (r = t.target) || void 0 === r ? void 0 : r.value) ? null : "undefined" === o ? void 0 : "true" === o || "false" !== o && (o[0] + o[o.length - 1] === "\"\"" || o[0] + o[o.length - 1] === "''" ? o.slice(1, -1) : "number" == typeof Number(o) && !isNaN(Number(o)) || "NaN" === o ? Number(o) : o), e.node.path);
		}, g = (0, u.computed)((function() {
			var t, n = null === (t = e.node) || void 0 === t ? void 0 : t.content;
			return null === n ? n = "null" : void 0 === n && (n = "undefined"), "string" === r.value ? "\"".concat(n, "\"") : n + "";
		})), m = function() {
			var t = e.renderNodeValue;
			return t ? t({
				node: e.node,
				defaultValue: g.value
			}) : g.value;
		}, b = function() {
			n("bracketsClick", !e.collapsed, e.node);
		}, N = function() {
			n("iconClick", !e.collapsed, e.node);
		}, C = function() {
			n("selectedChange", e.node);
		}, x = function() {
			n("nodeClick", e.node), f.value && e.selectOnClickNode && n("selectedChange", e.node);
		}, j = function() {
			n("nodeMouseover", e.node);
		}, S = function(t) {
			if (e.editable && !p.editing) {
				p.editing = !0;
				var n = function e(n) {
					var r;
					n.target !== t.target && (null === (r = n.target) || void 0 === r ? void 0 : r.parentElement) !== t.target && (p.editing = !1, document.removeEventListener("click", e));
				};
				document.removeEventListener("click", n), document.addEventListener("click", n);
			}
		}, O = function() {
			var e = (0, u.ref)(!1);
			return { copy: function() {
				var t, n = (t = k().mark((function t(n) {
					return k().wrap((function(t) {
						for (;;) switch (t.prev = t.next) {
							case 0: return t.prev = 0, t.next = 3, navigator.clipboard.writeText(n);
							case 3:
								e.value = !0, setTimeout((function() {
									e.value = !1;
								}), 300), t.next = 10;
								break;
							case 7: t.prev = 7, t.t0 = t.catch(0), console.error("[vue-json-pretty] Copy failed: ", t.t0);
							case 10:
							case "end": return t.stop();
						}
					}), t, null, [[0, 7]]);
				})), function() {
					var e = this, n = arguments;
					return new Promise((function(r, o) {
						var a = t.apply(e, n);
						function i(e) {
							w(a, r, o, i, c, "next", e);
						}
						function c(e) {
							w(a, r, o, i, c, "throw", e);
						}
						i(void 0);
					}));
				});
				return function(e) {
					return n.apply(this, arguments);
				};
			}() };
		}().copy, V = function() {
			var t = e.node, n = t.key, r = t.path, o = e.rootPath, a = new Function("data", "return data".concat(r.slice(o.length)))(e.data);
			O(JSON.stringify(n ? l({}, n, a) : a, null, 2));
		}, L = function() {
			var t = e.renderNodeActions;
			if (!t) return null;
			var n = { copy: V };
			return "function" == typeof t ? t({
				node: e.node,
				defaultActions: n
			}) : (0, u.createVNode)("span", {
				onClick: V,
				class: "vjs-tree-node-actions-item"
			}, [(0, u.createTextVNode)("copy")]);
		};
		return function() {
			var t, n = e.node;
			return (0, u.createVNode)("div", {
				class: {
					"vjs-tree-node": !0,
					"has-selector": e.showSelectController,
					"has-carets": e.showIcon,
					"is-highlight": e.highlightSelectedNode && e.checked,
					dark: "dark" === e.theme
				},
				onClick: x,
				onMouseover: j,
				style: e.style
			}, [
				e.showLineNumber && (0, u.createVNode)("span", { class: "vjs-node-index" }, [n.id + 1]),
				e.showSelectController && f.value && "objectEnd" !== n.type && "arrayEnd" !== n.type && (0, u.createVNode)(s, {
					isMultiple: i.value,
					checked: e.checked,
					onChange: C
				}, null),
				(0, u.createVNode)("div", { class: "vjs-indent" }, [Array.from(Array(n.level)).map((function(t, n) {
					return (0, u.createVNode)("div", {
						key: n,
						class: {
							"vjs-indent-unit": !0,
							"has-line": e.showLine
						}
					}, [Array.from(Array(e.indent)).map((function() {
						return (0, u.createVNode)(u.Fragment, null, [(0, u.createTextVNode)("\xA0")]);
					}))]);
				})), e.showIcon && (0, u.createVNode)(h, {
					nodeType: n.type,
					onClick: N
				}, null)]),
				n.key && (0, u.createVNode)("span", { class: "vjs-key" }, [(t = e.renderNodeKey, t ? t({
					node: e.node,
					defaultKey: a.value || ""
				}) : a.value), (0, u.createVNode)("span", { class: "vjs-colon" }, [":".concat(e.showKeyValueSpace ? " " : "")])]),
				(0, u.createVNode)("span", null, [
					"content" !== n.type && n.content ? (0, u.createVNode)(d, {
						data: n.content.toString(),
						onClick: b
					}, null) : (0, u.createVNode)("span", {
						class: o.value,
						onClick: !e.editable || e.editableTrigger && "click" !== e.editableTrigger ? void 0 : S,
						onDblclick: e.editable && "dblclick" === e.editableTrigger ? S : void 0
					}, [e.editable && p.editing ? (0, u.createVNode)("input", {
						value: g.value,
						onChange: v,
						style: {
							padding: "3px 8px",
							border: "1px solid #eee",
							boxShadow: "none",
							boxSizing: "border-box",
							borderRadius: 5,
							fontFamily: "inherit"
						}
					}, null) : m()]),
					n.showComma && (0, u.createVNode)("span", null, [","]),
					e.showLength && e.collapsed && (0, u.createVNode)("span", { class: "vjs-comment" }, [
						(0, u.createTextVNode)(" // "),
						n.length,
						(0, u.createTextVNode)(" items ")
					])
				]),
				e.renderNodeActions && (0, u.createVNode)("span", { class: "vjs-tree-node-actions" }, [L()])
			]);
		};
	}
});
function O(e, t) {
	var n = Object.keys(e);
	if (Object.getOwnPropertySymbols) {
		var r = Object.getOwnPropertySymbols(e);
		t && (r = r.filter((function(t) {
			return Object.getOwnPropertyDescriptor(e, t).enumerable;
		}))), n.push.apply(n, r);
	}
	return n;
}
function V(e) {
	for (var t = 1; t < arguments.length; t++) {
		var n = null != arguments[t] ? arguments[t] : {};
		t % 2 ? O(Object(n), !0).forEach((function(t) {
			l(e, t, n[t]);
		})) : Object.getOwnPropertyDescriptors ? Object.defineProperties(e, Object.getOwnPropertyDescriptors(n)) : O(Object(n)).forEach((function(t) {
			Object.defineProperty(e, t, Object.getOwnPropertyDescriptor(n, t));
		}));
	}
	return e;
}
var L = (0, u.defineComponent)({
	name: "Tree",
	props: V(V({}, j), {}, {
		collapsedNodeLength: {
			type: Number,
			default: 1 / 0
		},
		deep: {
			type: Number,
			default: 1 / 0
		},
		pathCollapsible: {
			type: Function,
			default: function() {
				return !1;
			}
		},
		virtual: {
			type: Boolean,
			default: !1
		},
		height: {
			type: Number,
			default: 400
		},
		itemHeight: {
			type: Number,
			default: 20
		},
		dynamicHeight: {
			type: Boolean,
			default: !0
		},
		selectedValue: {
			type: [String, Array],
			default: function() {
				return "";
			}
		},
		collapsedOnClickBrackets: {
			type: Boolean,
			default: !0
		},
		style: Object,
		onSelectedChange: { type: Function },
		theme: {
			type: String,
			default: "light"
		}
	}),
	slots: [
		"renderNodeKey",
		"renderNodeValue",
		"renderNodeActions"
	],
	emits: [
		"nodeClick",
		"nodeMouseover",
		"bracketsClick",
		"iconClick",
		"selectedChange",
		"update:selectedValue",
		"update:data"
	],
	setup: function(e, t) {
		var n = t.emit, r = t.slots, o = (0, u.ref)(), a = (0, u.computed)((function() {
			return g(e.data, e.rootPath);
		})), d = function(t, n) {
			return a.value.reduce((function(r, o) {
				var a, i = o.level >= t || o.length >= n, c = null === (a = e.pathCollapsible) || void 0 === a ? void 0 : a.call(e, o);
				return "objectStart" !== o.type && "arrayStart" !== o.type || !i && !c ? r : V(V({}, r), {}, l({}, o.path, 1));
			}), {});
		}, s = (0, u.reactive)({
			translateY: 0,
			visibleData: null,
			hiddenPaths: d(e.deep, e.collapsedNodeLength),
			startIndex: 0,
			endIndex: 0
		}), h = [], f = [], p = 0, v = {}, y = function(t) {
			h = Array(t).fill(0).map((function() {
				return e.itemHeight || 20;
			})), (f = new Array(t + 1))[0] = 0;
			for (var n = 0; n < t; n++) f[n + 1] = f[n] + h[n];
			p = f[t] || 0;
		}, m = function(e) {
			var t = h.length;
			e < 0 && (e = 0), e > t && (e = t);
			for (var n = e; n < t; n++) f[n + 1] = f[n] + h[n];
			p = f[t] || 0;
		}, w = function(e, t) {
			for (var n = 0, r = e.length - 1; n < r;) {
				var o = n + r >>> 1;
				e[o] < t ? n = o + 1 : r = o;
			}
			return n;
		}, N = (0, u.computed)((function() {
			for (var e = null, t = [], n = a.value.length, r = 0; r < n; r++) {
				var o = V(V({}, a.value[r]), {}, { id: r }), i = s.hiddenPaths[o.path];
				if (e && e.path === o.path) {
					var c = "objectStart" === e.type, l = V(V(V({}, o), e), {}, {
						showComma: o.showComma,
						content: c ? "{...}" : "[...]",
						type: c ? "objectCollapsed" : "arrayCollapsed"
					});
					e = null, t.push(l);
				} else {
					if (i && !e) {
						e = o;
						continue;
					}
					if (e) continue;
					t.push(o);
				}
			}
			return t;
		})), k = (0, u.computed)((function() {
			var t = e.selectedValue;
			return t && "multiple" === e.selectableType && Array.isArray(t) ? t : [t];
		})), C = (0, u.computed)((function() {
			return !e.selectableType || e.selectOnClickNode || e.showSelectController ? "" : "When selectableType is not null, selectOnClickNode and showSelectController cannot be false at the same time, because this will cause the selection to fail.";
		})), x = (0, u.computed)((function() {
			return e.dynamicHeight ? p || 0 : N.value.length * e.itemHeight;
		})), j = function t() {
			var n = N.value;
			if (n) if (e.virtual) {
				var r, a = (null === (r = o.value) || void 0 === r ? void 0 : r.scrollTop) || 0;
				if (e.dynamicHeight) {
					h.length !== n.length && y(n.length);
					var i = function(e) {
						var t = w(f, e + 1e-4);
						return Math.max(0, Math.min(t - 1, h.length - 1));
					}(a), c = function(e, t) {
						var n = w(f, e + t);
						return Math.max(0, Math.min(n + 1, h.length));
					}(a, e.height), l = Math.max(0, i - 5), d = Math.min(n.length, c + 5);
					s.startIndex = l, s.endIndex = d, s.translateY = f[l] || 0, s.visibleData = n.slice(l, d), (0, u.nextTick)().then((function() {
						for (var e = !1, n = s.startIndex; n < s.endIndex; n++) {
							var r = v[n];
							if (r) {
								var o = r.offsetHeight;
								o && h[n] !== o && (h[n] = o, f[n + 1] = f[n] + h[n], m(n + 1), e = !0);
							}
						}
						e && t();
					}));
				} else {
					var p = e.height / e.itemHeight, g = Math.floor(a / e.itemHeight), b = g < 0 ? 0 : g + p > n.length ? n.length - p : g;
					b < 0 && (b = 0);
					var k = b + p;
					s.translateY = b * e.itemHeight, s.startIndex = b, s.endIndex = k, s.visibleData = n.slice(b, k);
				}
			} else s.translateY = 0, s.startIndex = 0, s.endIndex = n.length, s.visibleData = n;
		}, O = null, L = function() {
			O && cancelAnimationFrame(O), O = requestAnimationFrame((function() {
				j();
			}));
		}, P = function(t) {
			var r, o, a = t.path, l = e.selectableType;
			if ("multiple" === l) {
				var u = k.value.findIndex((function(e) {
					return e === a;
				})), d = c(k.value);
				-1 !== u ? d.splice(u, 1) : d.push(a), n("update:selectedValue", d), n("selectedChange", d, c(k.value));
			} else if ("single" === l && k.value[0] !== a) {
				var s = (r = k.value, o = 1, function(e) {
					if (Array.isArray(e)) return e;
				}(r) || function(e, t) {
					var n = null == e ? null : "undefined" != typeof Symbol && e[Symbol.iterator] || e["@@iterator"];
					if (null != n) {
						var r, o, a = [], i = !0, c = !1;
						try {
							for (n = n.call(e); !(i = (r = n.next()).done) && (a.push(r.value), !t || a.length !== t); i = !0);
						} catch (e) {
							c = !0, o = e;
						} finally {
							try {
								i || null == n.return || n.return();
							} finally {
								if (c) throw o;
							}
						}
						return a;
					}
				}(r, o) || i(r, o) || function() {
					throw new TypeError("Invalid attempt to destructure non-iterable instance.\nIn order to be iterable, non-array objects must have a [Symbol.iterator]() method.");
				}())[0], h = a;
				n("update:selectedValue", h), n("selectedChange", h, s);
			}
		}, T = function(e) {
			n("nodeClick", e);
		}, E = function(e) {
			n("nodeMouseover", e);
		}, A = function(e, t) {
			if (e) s.hiddenPaths = V(V({}, s.hiddenPaths), {}, l({}, t, 1));
			else {
				var n = V({}, s.hiddenPaths);
				delete n[t], s.hiddenPaths = n;
			}
		}, F = function(t, r) {
			e.collapsedOnClickBrackets && A(t, r.path), n("bracketsClick", t, r);
		}, I = function(e, t) {
			A(e, t.path), n("iconClick", e, t);
		}, B = function(t, r) {
			var o = b(e.data), a = e.rootPath;
			new Function("data", "val", "data".concat(r.slice(a.length), "=val"))(o, t), n("update:data", o);
		};
		return (0, u.watchEffect)((function() {
			C.value && function(e) {
				throw new Error("[VueJSONPretty] ".concat(e));
			}(C.value);
		})), (0, u.watchEffect)((function() {
			N.value && (e.virtual && e.dynamicHeight && h.length !== N.value.length && y(N.value.length), j());
		})), (0, u.watch)((function() {
			return [
				e.dynamicHeight,
				e.itemHeight,
				a.value.length
			];
		}), (function() {
			e.virtual && e.dynamicHeight && (y(N.value.length), (0, u.nextTick)(j));
		})), (0, u.watch)((function() {
			return e.deep;
		}), (function(t) {
			t && (s.hiddenPaths = d(t, e.collapsedNodeLength));
		})), (0, u.watch)((function() {
			return e.collapsedNodeLength;
		}), (function(t) {
			t && (s.hiddenPaths = d(e.deep, t));
		})), function() {
			var t, n, i, c, l, d = null !== (t = e.renderNodeKey) && void 0 !== t ? t : r.renderNodeKey, h = null !== (n = e.renderNodeValue) && void 0 !== n ? n : r.renderNodeValue, f = null !== (i = null !== (c = e.renderNodeActions) && void 0 !== c ? c : r.renderNodeActions) && void 0 !== i && i, p = null === (l = s.visibleData) || void 0 === l ? void 0 : l.map((function(t, n) {
				var r = s.startIndex + n;
				return (0, u.createVNode)("div", {
					key: t.id,
					ref: function(e) {
						return function(e, t) {
							t ? v[e] = t : delete v[e];
						}(r, e || null);
					}
				}, [(0, u.createVNode)(S, {
					data: e.data,
					rootPath: e.rootPath,
					indent: e.indent,
					node: t,
					collapsed: !!s.hiddenPaths[t.path],
					theme: e.theme,
					showDoubleQuotes: e.showDoubleQuotes,
					showLength: e.showLength,
					checked: k.value.includes(t.path),
					selectableType: e.selectableType,
					showLine: e.showLine,
					showLineNumber: e.showLineNumber,
					showSelectController: e.showSelectController,
					selectOnClickNode: e.selectOnClickNode,
					nodeSelectable: e.nodeSelectable,
					highlightSelectedNode: e.highlightSelectedNode,
					editable: e.editable,
					editableTrigger: e.editableTrigger,
					showIcon: e.showIcon,
					showKeyValueSpace: e.showKeyValueSpace,
					renderNodeKey: d,
					renderNodeValue: h,
					renderNodeActions: f,
					onNodeClick: T,
					onNodeMouseover: E,
					onBracketsClick: F,
					onIconClick: I,
					onSelectedChange: P,
					onValueChange: B,
					class: e.dynamicHeight ? "dynamic-height" : void 0,
					style: e.dynamicHeight ? {} : e.itemHeight && 20 !== e.itemHeight ? { lineHeight: "".concat(e.itemHeight, "px") } : {}
				}, null)]);
			}));
			return (0, u.createVNode)("div", {
				ref: o,
				class: {
					"vjs-tree": !0,
					"is-virtual": e.virtual,
					dark: "dark" === e.theme
				},
				onScroll: e.virtual ? L : void 0,
				style: e.showLineNumber ? V({ paddingLeft: "".concat(12 * Number(a.value.length.toString().length), "px") }, e.style) : e.style
			}, [e.virtual ? (0, u.createVNode)("div", {
				class: "vjs-tree-list",
				style: { height: "".concat(e.height, "px") }
			}, [(0, u.createVNode)("div", {
				class: "vjs-tree-list-holder",
				style: { height: "".concat(x.value, "px") }
			}, [(0, u.createVNode)("div", {
				class: "vjs-tree-list-holder-inner",
				style: { transform: "translateY(".concat(s.translateY, "px)") }
			}, [p])])]) : p]);
		};
	}
});
var P = o.A;
var m$1 = {
	success: { pattern: [{
		duration: 30,
		intensity: .5
	}, {
		delay: 60,
		duration: 40,
		intensity: 1
	}] },
	warning: { pattern: [{
		duration: 40,
		intensity: .8
	}, {
		delay: 100,
		duration: 40,
		intensity: .6
	}] },
	error: { pattern: [
		{
			duration: 40,
			intensity: .9
		},
		{
			delay: 40,
			duration: 40,
			intensity: .9
		},
		{
			delay: 40,
			duration: 40,
			intensity: .9
		}
	] },
	light: { pattern: [{
		duration: 15,
		intensity: .4
	}] },
	medium: { pattern: [{
		duration: 25,
		intensity: .7
	}] },
	heavy: { pattern: [{
		duration: 35,
		intensity: 1
	}] },
	soft: { pattern: [{
		duration: 40,
		intensity: .5
	}] },
	rigid: { pattern: [{
		duration: 10,
		intensity: 1
	}] },
	selection: { pattern: [{
		duration: 8,
		intensity: .3
	}] },
	nudge: { pattern: [{
		duration: 80,
		intensity: .8
	}, {
		delay: 80,
		duration: 50,
		intensity: .3
	}] },
	buzz: { pattern: [{
		duration: 1e3,
		intensity: 1
	}] }
};
var v$1 = 16;
var x$1 = 184;
var g$1 = 1e3;
var b$1 = 20;
function C$1(o) {
	if (typeof o == "number") return { vibrations: [{ duration: o }] };
	if (typeof o == "string") {
		let i = m$1[o];
		return i ? { vibrations: i.pattern.map((t) => ({ ...t })) } : (console.warn(`[web-haptics] Unknown preset: "${o}"`), null);
	}
	if (Array.isArray(o)) {
		if (o.length === 0) return { vibrations: [] };
		if (typeof o[0] == "number") {
			let i = o, t = [];
			for (let e = 0; e < i.length; e += 2) {
				let n = e > 0 ? i[e - 1] : 0;
				t.push({
					...n > 0 && { delay: n },
					duration: i[e]
				});
			}
			return { vibrations: t };
		}
		return { vibrations: o.map((i) => ({ ...i })) };
	}
	return { vibrations: o.pattern.map((i) => ({ ...i })) };
}
function w$1(o, i) {
	if (i >= 1) return [o];
	if (i <= 0) return [];
	let t = Math.max(1, Math.round(b$1 * i)), e = b$1 - t, n = [], s = o;
	for (; s >= b$1;) n.push(t), n.push(e), s -= b$1;
	if (s > 0) {
		let a = Math.max(1, Math.round(s * i));
		n.push(a);
		let r = s - a;
		r > 0 && n.push(r);
	}
	return n;
}
function I(o, i) {
	let t = [];
	for (let e = 0; e < o.length; e++) {
		let n = o[e], s = Math.max(0, Math.min(1, n.intensity ?? i)), a = n.delay ?? 0;
		a > 0 && (t.length > 0 && t.length % 2 === 0 ? t[t.length - 1] += a : (t.length === 0 && t.push(0), t.push(a)));
		let r = w$1(n.duration, s);
		if (r.length === 0) {
			t.length > 0 && t.length % 2 === 0 ? t[t.length - 1] += n.duration : n.duration > 0 && (t.push(0), t.push(n.duration));
			continue;
		}
		for (let d of r) t.push(d);
	}
	return t;
}
var M = 0;
var h$1 = class o {
	hapticLabel = null;
	domInitialized = !1;
	instanceId;
	debug;
	showSwitch;
	rafId = null;
	patternResolve = null;
	audioCtx = null;
	audioFilter = null;
	audioGain = null;
	audioBuffer = null;
	constructor(i) {
		this.instanceId = ++M, this.debug = i?.debug ?? !1, this.showSwitch = i?.showSwitch ?? !1;
	}
	static isSupported = typeof navigator < "u" && typeof navigator.vibrate == "function";
	async trigger(i = [{
		duration: 25,
		intensity: .7
	}], t) {
		let e = C$1(i);
		if (!e) return;
		let { vibrations: n } = e;
		if (n.length === 0) return;
		let s = Math.max(0, Math.min(1, t?.intensity ?? .5));
		for (let a of n) if (a.duration > g$1 && (a.duration = g$1), !Number.isFinite(a.duration) || a.duration < 0 || a.delay !== void 0 && (!Number.isFinite(a.delay) || a.delay < 0)) {
			console.warn("[web-haptics] Invalid vibration values. Durations and delays must be finite non-negative numbers.");
			return;
		}
		if (o.isSupported && navigator.vibrate(I(n, s)), !o.isSupported || this.debug) {
			if (this.ensureDOM(), !this.hapticLabel) return;
			this.debug && await this.ensureAudio(), this.stopPattern();
			let r = (n[0]?.delay ?? 0) === 0;
			if (r && (this.hapticLabel.click(), this.debug && this.audioCtx)) {
				let d = Math.max(0, Math.min(1, n[0].intensity ?? s));
				this.playClick(d);
			}
			await this.runPattern(n, s, r);
		}
	}
	cancel() {
		this.stopPattern(), o.isSupported && navigator.vibrate(0);
	}
	destroy() {
		this.stopPattern(), this.hapticLabel && (this.hapticLabel.remove(), this.hapticLabel = null, this.domInitialized = !1), this.audioCtx && (this.audioCtx.close(), this.audioCtx = null, this.audioFilter = null, this.audioGain = null, this.audioBuffer = null);
	}
	setDebug(i) {
		this.debug = i, !i && this.audioCtx && (this.audioCtx.close(), this.audioCtx = null, this.audioFilter = null, this.audioGain = null, this.audioBuffer = null);
	}
	setShowSwitch(i) {
		if (this.showSwitch = i, this.hapticLabel) {
			let t = this.hapticLabel.querySelector("input");
			this.hapticLabel.style.display = i ? "" : "none", t && (t.style.display = i ? "" : "none");
		}
	}
	stopPattern() {
		this.rafId !== null && (cancelAnimationFrame(this.rafId), this.rafId = null), this.patternResolve?.(), this.patternResolve = null;
	}
	runPattern(i, t, e) {
		return new Promise((n) => {
			this.patternResolve = n;
			let s = [], a = 0;
			for (let u of i) {
				let p = Math.max(0, Math.min(1, u.intensity ?? t)), l = u.delay ?? 0;
				l > 0 && (a += l, s.push({
					end: a,
					isOn: !1,
					intensity: 0
				})), a += u.duration, s.push({
					end: a,
					isOn: !0,
					intensity: p
				});
			}
			let r = a, d = 0, c = -1, y = (u) => {
				d === 0 && (d = u);
				let p = u - d;
				if (p >= r) {
					this.rafId = null, this.patternResolve = null, n();
					return;
				}
				let l = s[0];
				for (let f of s) if (p < f.end) {
					l = f;
					break;
				}
				if (l.isOn) {
					let f = v$1 + (1 - l.intensity) * x$1;
					c === -1 ? (c = u, e || (this.hapticLabel?.click(), this.debug && this.audioCtx && this.playClick(l.intensity), e = !0)) : u - c >= f && (this.hapticLabel?.click(), this.debug && this.audioCtx && this.playClick(l.intensity), c = u);
				}
				this.rafId = requestAnimationFrame(y);
			};
			this.rafId = requestAnimationFrame(y);
		});
	}
	playClick(i) {
		if (!this.audioCtx || !this.audioFilter || !this.audioGain || !this.audioBuffer) return;
		let t = this.audioBuffer.getChannelData(0);
		for (let a = 0; a < t.length; a++) t[a] = (Math.random() * 2 - 1) * Math.exp(-a / 25);
		this.audioGain.gain.value = .5 * i;
		let e = 2e3 + i * 2e3, n = 1 + (Math.random() - .5) * .3;
		this.audioFilter.frequency.value = e * n;
		let s = this.audioCtx.createBufferSource();
		s.buffer = this.audioBuffer, s.connect(this.audioFilter), s.onended = () => s.disconnect(), s.start();
	}
	async ensureAudio() {
		if (!this.audioCtx && typeof AudioContext < "u") {
			this.audioCtx = new AudioContext(), this.audioFilter = this.audioCtx.createBiquadFilter(), this.audioFilter.type = "bandpass", this.audioFilter.frequency.value = 4e3, this.audioFilter.Q.value = 8, this.audioGain = this.audioCtx.createGain(), this.audioFilter.connect(this.audioGain), this.audioGain.connect(this.audioCtx.destination);
			let i = .004;
			this.audioBuffer = this.audioCtx.createBuffer(1, this.audioCtx.sampleRate * i, this.audioCtx.sampleRate);
			let t = this.audioBuffer.getChannelData(0);
			for (let e = 0; e < t.length; e++) t[e] = (Math.random() * 2 - 1) * Math.exp(-e / 25);
		}
		this.audioCtx?.state === "suspended" && await this.audioCtx.resume();
	}
	ensureDOM() {
		if (this.domInitialized || typeof document > "u") return;
		let i = `web-haptics-${this.instanceId}`, t = document.createElement("label");
		t.setAttribute("for", i), t.textContent = "Haptic feedback", t.style.position = "fixed", t.style.bottom = "10px", t.style.left = "10px", t.style.padding = "5px 10px", t.style.backgroundColor = "rgba(0, 0, 0, 0.7)", t.style.color = "white", t.style.fontFamily = "sans-serif", t.style.fontSize = "14px", t.style.borderRadius = "4px", t.style.zIndex = "9999", t.style.userSelect = "none", this.hapticLabel = t;
		let e = document.createElement("input");
		e.type = "checkbox", e.setAttribute("switch", ""), e.id = i, e.style.all = "initial", e.style.appearance = "auto", this.showSwitch || (t.style.display = "none", e.style.display = "none"), t.appendChild(e), document.body.appendChild(t), this.domInitialized = !0;
	}
};
function O$1(o) {
	let i = null;
	onMounted(() => {
		i = new h$1(o);
	}), onUnmounted(() => {
		i?.destroy(), i = null;
	}), watch(() => o?.debug, (s) => {
		i?.setDebug(s ?? !1);
	});
	let t = (s, a) => i?.trigger(s, a), e = () => i?.cancel();
	return {
		trigger: t,
		cancel: e,
		isSupported: h$1.isSupported
	};
}
/**
* Drives one composer voice control through the voice host.
*
* The host owns the microphone, encoding, transcription, and submission. This composable sends commands by identity and
* derives its phase from host snapshots, so a follower window cannot open its own microphone.
*
* Use when:
* - A chat composer offers hold-to-record voice messages and dictation into its text
*
* Expects:
* - The current application context connects a voice host through `useVoiceStore().connectOutput`
*/
function useVoiceComposer(options) {
	const { t } = useI18n();
	const controls = useVoiceControlsStore();
	const hearing = useHearingStore();
	const active = shallowRef();
	const startedAt = shallowRef();
	const message = computed(() => {
		const recording = active.value;
		return recording?.mode === "audio" ? controls.messages.find((item) => item.id === recording.id) : void 0;
	});
	const input = computed(() => {
		const recording = active.value;
		return recording?.mode === "transcription" && controls.snapshot.input?.requestId === recording.id ? controls.snapshot.input : void 0;
	});
	const phase = computed(() => {
		const recording = active.value;
		if (!recording) return "idle";
		if (recording.finishing) return "processing";
		const state = recording.mode === "audio" ? message.value?.phase : input.value?.phase;
		if (state === "capturing") return "recording";
		if (state === "finalizing" || state === "settled") return "processing";
		return "starting";
	});
	/**
	* Recorded voice messages of this session that wait for the user.
	* A message waits when it finished without sending, or when its send failed. Then `error` is set.
	* Each one keeps its recording until the user sends or discards it.
	*/
	const pending = computed(() => controls.messages.filter((item) => item.sessionId === options.sessionId() && item.phase === "ready" && item.id !== active.value?.id));
	const transcript = computed(() => input.value?.text ?? "");
	const level = computed(() => phase.value === "recording" ? controls.level : 0);
	/** When capture ended. The time stops there while the recording finishes. */
	const stoppedAt = shallowRef();
	watch(phase, (value) => {
		if (value === "recording") startedAt.value ??= Date.now();
		if (value === "processing") stoppedAt.value = Date.now();
		if (value === "idle") {
			startedAt.value = void 0;
			stoppedAt.value = void 0;
		}
	});
	const now = useNow({ interval: 250 });
	/** The recording time as `m:ss`. It runs while capture runs and stops while the recording finishes. */
	const elapsed = computed(() => {
		if (!startedAt.value) return formatClockDuration(0);
		return formatClockDuration(((stoppedAt.value ?? now.value.getTime()) - startedAt.value) / 1e3);
	});
	watch(message, (snapshot) => {
		const recording = active.value;
		if (recording?.mode !== "audio") return;
		if (snapshot) {
			recording.seen = true;
			if (snapshot.phase === "failed") {
				options.onError(snapshot.error ?? "Voice message failed");
				controls.messageCommand({
					type: "discard",
					id: recording.id
				}).catch(() => {});
				active.value = void 0;
			} else if (snapshot.phase === "ready" && snapshot.error) {
				options.onError(snapshot.error);
				active.value = void 0;
			} else if (snapshot.phase === "ready" && (!recording.finishing || !recording.send)) active.value = void 0;
			else if (snapshot.phase === "sending" && recording.finishing) {
				options.onSent?.();
				active.value = void 0;
			}
			return;
		}
		if (recording.seen) {
			if (recording.finishing) options.onSent?.();
			active.value = void 0;
		}
	});
	watch(input, (snapshot) => {
		const recording = active.value;
		if (recording?.mode !== "transcription" || recording.finishing) return;
		if (!snapshot) {
			if (recording.seen) active.value = void 0;
			return;
		}
		recording.seen = true;
		if (snapshot.phase !== "settled") return;
		active.value = void 0;
		if (controls.snapshot.error) options.onError(controls.snapshot.error);
	});
	const recorded = /* @__PURE__ */ new Set();
	const stopDropped = getSpeechBusContext().on(voiceMessageDropped, ({ body }) => {
		if (body && recorded.delete(body.id)) options.onError(t("stage.chat.voice-message.no-speech"));
	});
	onScopeDispose(stopDropped);
	/** Ends the recording `id` with an error. A newer recording keeps the control, so a late failure only reports. */
	function fail(id, cause, fallback) {
		if (active.value?.id === id) active.value = void 0;
		options.onError(errorMessageFrom(cause) ?? fallback);
	}
	/**
	* A command goes to the window that owns the microphone. When no window answers (the host is closed, or this
	* window runs without the recording host), the promise never settles and the button looks broken: it stays idle
	* with no spinner, no toast and no error. Give up after a few seconds and say so.
	*/
	function withHostTimeout(pending, ms = 4e3) {
		return Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve(void 0), ms))]);
	}
	/** Stops assistant speech that still plays, so the recording does not capture it. Best effort: a closed host is fine. */
	async function hushOwnVoice() {
		const bus = getSpeechBusContext();
		return await hushOwnVoiceForRecording({
			getTurns: () => defineInvoke(bus, voiceGetTurns)(),
			interrupt: (turns, cause) => defineInvoke(bus, voiceInterrupt)({
				turns,
				cause
			}),
			log: (message, detail) => console.info(`[voice] ${message}:`, detail.turns, detail.status)
		});
	}
	/** Starts one recording. A second call while a recording is active does nothing. */
	async function start(mode) {
		if (active.value) return;
		await hushOwnVoice().catch(() => void 0);
		const id = nanoid();
		const sessionId = options.sessionId();
		if (mode === "audio") {
			recorded.add(id);
			active.value = {
				mode,
				id,
				finishing: false,
				seen: false,
				send: true
			};
			const replyToMessageId = options.replyToMessageId?.();
			const tools = options.tools?.();
			const result = await withHostTimeout(controls.messageCommand({
				type: "record",
				id,
				sessionId,
				...replyToMessageId ? { replyToMessageId } : {},
				...tools ? { tools: [...tools] } : {}
			})).catch((cause) => {
				fail(id, cause, "Could not start recording");
			});
			if (result?.status === "closed") fail(id, void 0, t("stage.chat.voice-composer.unavailable"));
			if (!result) fail(id, void 0, t("stage.chat.voice-composer.unavailable"));
			return;
		}
		active.value = {
			mode,
			id,
			finishing: false,
			seen: false
		};
		const result = await withHostTimeout(controls.command({
			type: "begin",
			requestId: id,
			sessionId,
			target: "composer"
		})).catch((cause) => {
			fail(id, cause, "Could not start dictation");
		});
		if (result?.status === "closed") fail(id, void 0, t("stage.chat.voice-composer.unavailable"));
		if (!result) fail(id, void 0, t("stage.chat.voice-composer.unavailable"));
	}
	/**
	* Ends the recording normally.
	* A voice message is sent after encoding when `send` is true. Otherwise it waits in `pending`.
	* Dictation text goes to `onTranscript`.
	* A recording that has not captured audio yet is discarded, because it has nothing to send.
	*/
	async function finish(finishOptions = {}) {
		const recording = active.value;
		if (!recording || recording.finishing) return "cancelled";
		if (phase.value === "starting") {
			await cancel();
			return "cancelled";
		}
		const sendAfterEncoding = finishOptions.send ?? true;
		active.value = recording.mode === "audio" ? {
			...recording,
			finishing: true,
			send: sendAfterEncoding
		} : {
			...recording,
			finishing: true
		};
		if (recording.mode === "audio") try {
			await controls.messageCommand({
				type: "finish",
				id: recording.id,
				send: sendAfterEncoding
			});
			return "finished";
		} catch (cause) {
			fail(recording.id, cause, "Could not finish recording");
			return "failed";
		}
		try {
			const result = await controls.command({
				type: "end",
				requestId: recording.id
			});
			if (active.value?.id !== recording.id) return "cancelled";
			active.value = void 0;
			if (!result.text) return "empty";
			options.onTranscript(result.text);
			return "inserted";
		} catch (cause) {
			fail(recording.id, cause, "Could not finish dictation");
			return "failed";
		}
	}
	/** Discards the recording. Nothing is sent or inserted. */
	async function cancel() {
		const recording = active.value;
		if (!recording) return;
		active.value = void 0;
		if (recording.mode === "audio") await controls.messageCommand({
			type: "discard",
			id: recording.id
		}).catch(() => {});
		else await controls.command({
			type: "cancel",
			requestId: recording.id
		}).catch(() => {});
	}
	/**
	* Sends a pending voice message, or sends a failed one again. `text` goes into the same user message.
	* Returns whether the chat accepted it. A failure is reported through `onError` and keeps the message pending.
	*/
	/** Voice messages whose send runs now. A second send of one of them, for example a double Enter, does nothing. */
	const sending = /* @__PURE__ */ new Set();
	async function send(id, text) {
		if (sending.has(id)) return "busy";
		sending.add(id);
		try {
			await controls.messageCommand({
				type: "send",
				id,
				...text?.trim() ? { text } : {}
			});
			options.onSent?.();
			return "sent";
		} catch (cause) {
			options.onError(errorMessageFrom(cause) ?? "Could not send voice message");
			return "failed";
		} finally {
			sending.delete(id);
		}
	}
	async function discard(id) {
		await controls.messageCommand({
			type: "discard",
			id
		}).catch(() => {});
	}
	onScopeDispose(() => {
		cancel();
	});
	return {
		/** Whether the voice host is connected. Controls are unusable without it. */
		available: computed(() => controls.snapshot.connected),
		/** Whether dictation can run. Dictation needs a configured Hearing transcription provider. */
		transcriptionConfigured: computed(() => hearing.configured),
		mode: computed(() => active.value?.mode),
		phase,
		transcript,
		level,
		startedAt,
		elapsed,
		pending,
		start,
		finish,
		cancel,
		send,
		discard
	};
}

export { useVoiceComposer };
