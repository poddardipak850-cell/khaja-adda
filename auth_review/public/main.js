/* ====================================================================
   main.js - Khaja Adda storefront, cart, checkout, payments, loyalty
   ==================================================================== */
(function () {
  "use strict";

  var CART_KEY = "khaja_adda_cart_v1";
  var DELIVERY_FEE_NPR = 50;
  var FREE_DELIVERY_THRESHOLD_NPR = 1000;
  var page = document.body.dataset.page || "home";

  function qs(selector, root) {
    return (root || document).querySelector(selector);
  }

  function qsa(selector, root) {
    return Array.prototype.slice.call(
      (root || document).querySelectorAll(selector),
    );
  }

  function formatMrp(amount) {
    return "MRP: Rs. " + Number(amount || 0).toLocaleString("en-IN");
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function apiOrigin() {
    return window.khajaAuth && window.khajaAuth.apiOrigin
      ? window.khajaAuth.apiOrigin
      : "";
  }

  function apiCall(apiPath, method, body) {
    if (window.khajaAuth && typeof window.khajaAuth.request === "function") {
      return window.khajaAuth.request(apiPath, method, body);
    }
    var opts = {
      method: method || "GET",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
    };
    if (opts.method !== "GET") opts.body = JSON.stringify(body || {});
    return fetch(apiPath, opts)
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            return { ok: res.ok, status: res.status, data: data };
          });
      })
      .catch(function () {
        return {
          ok: false,
          status: 0,
          data: { message: "Cannot reach the server. Please try again." },
        };
      });
  }

  function formDataCall(apiPath, formData) {
    if (
      window.khajaAuth &&
      typeof window.khajaAuth.requestFormData === "function"
    ) {
      return window.khajaAuth.requestFormData(apiPath, formData);
    }
    return fetch(apiOrigin() + apiPath, {
      method: "POST",
      credentials: "same-origin",
      body: formData,
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            return { ok: res.ok, status: res.status, data: data };
          });
      })
      .catch(function () {
        return {
          ok: false,
          status: 0,
          data: { message: "Cannot reach the server. Please try again." },
        };
      });
  }

  function notify(msg) {
    if (window.khajaAuth && typeof window.khajaAuth.toast === "function") {
      window.khajaAuth.toast(msg);
      return;
    }
    var el = document.createElement("div");
    el.className = "toast";
    el.setAttribute("role", "status");
    el.textContent = msg;
    document.body.appendChild(el);
    setTimeout(function () {
      el.remove();
    }, 3000);
  }

  function paymentMethodLabel(method) {
    var map = {
      esewa_qr: "eSewa QR Payment",
      esewa_gateway: "eSewa Merchant Gateway",
      bank_qr: "Bank QR Payment",
      cash_on_delivery: "Cash on Delivery",
    };
    return map[method] || method;
  }

  function statusClass(status) {
    return "status-" + String(status || "pending").toLowerCase().replace(/\s+/g, "-");
  }

  /* ------------------------------------------------------------------
     1. SWIPER & MOBILE MENU
  ------------------------------------------------------------------ */
  if (typeof Swiper !== "undefined" && qs(".mySwiper")) {
    new Swiper(".mySwiper", {
      loop: true,
      navigation: {
        nextEl: "#next",
        prevEl: "#prev",
      },
    });
  }

  (function initMobileMenu() {
    var hamburger = qs(".hamburger");
    var menu = qs(".mobile-menu");
    if (!hamburger || !menu) return;

    hamburger.addEventListener("click", function (e) {
      e.preventDefault();
      menu.classList.toggle("mobile-menu-active");
    });

    menu.addEventListener("click", function (e) {
      if (e.target.closest("a, button")) {
        menu.classList.remove("mobile-menu-active");
      }
    });
  })();

  /* ------------------------------------------------------------------
     2. PERSISTENT CART STATE & SIDEBAR DRAWER
  ------------------------------------------------------------------ */
  function loadCart() {
    try {
      var raw = localStorage.getItem(CART_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (e) {
      return [];
    }
  }

  function saveCart(items) {
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(items));
    } catch (e) {}
  }

  function getCartStats(items) {
    var count = 0;
    var subtotal = 0;
    items.forEach(function (item) {
      count += Number(item.quantity) || 0;
      subtotal += (Number(item.priceNpr) || 0) * (Number(item.quantity) || 0);
    });
    var deliveryFee =
      subtotal === 0
        ? 0
        : subtotal >= FREE_DELIVERY_THRESHOLD_NPR
          ? 0
          : DELIVERY_FEE_NPR;
    return {
      count: count,
      subtotalNpr: subtotal,
      deliveryFeeNpr: deliveryFee,
      originalAmountNpr: subtotal + deliveryFee,
      totalNpr: subtotal + deliveryFee,
    };
  }

  function addToCart(item) {
    var cart = loadCart();
    var existing = cart.find(function (entry) {
      return entry.menuItemId === item.id;
    });
    if (existing) {
      existing.quantity = Math.min(50, existing.quantity + 1);
      existing.priceNpr = item.priceNpr;
      existing.name = item.name;
      existing.imageUrl = item.imageUrl;
    } else {
      cart.push({
        menuItemId: item.id,
        name: item.name,
        priceNpr: item.priceNpr,
        imageUrl: item.imageUrl,
        quantity: 1,
      });
    }
    saveCart(cart);
    syncCartUI();
    notify(item.name + " added to cart");
  }

  function updateCartQuantity(menuItemId, delta) {
    var cart = loadCart();
    var next = [];
    cart.forEach(function (item) {
      if (item.menuItemId === menuItemId) {
        var updatedQty = item.quantity + delta;
        if (updatedQty > 0) {
          item.quantity = Math.min(50, updatedQty);
          next.push(item);
        }
      } else {
        next.push(item);
      }
    });
    saveCart(next);
    syncCartUI();
  }

  function removeCartItem(menuItemId) {
    var cart = loadCart().filter(function (item) {
      return item.menuItemId !== menuItemId;
    });
    saveCart(cart);
    syncCartUI();
  }

  function clearCart() {
    saveCart([]);
    syncCartUI();
  }

  var cartBackdrop = null;
  var cartDrawer = null;

  function ensureCartDrawer() {
    if (cartDrawer) return;

    cartBackdrop = document.createElement("div");
    cartBackdrop.className = "cart-backdrop";
    cartBackdrop.hidden = true;

    cartDrawer = document.createElement("aside");
    cartDrawer.className = "cart-drawer";
    cartDrawer.setAttribute("aria-label", "Shopping cart");
    cartDrawer.hidden = true;
    cartDrawer.innerHTML =
      '<div class="cart-drawer-header">' +
      '  <h3>Your Cart</h3>' +
      '  <button type="button" class="cart-close-btn" id="cartCloseBtn" aria-label="Close cart">&times;</button>' +
      "</div>" +
      '<div class="cart-drawer-body" id="cartDrawerBody"></div>' +
      '<div class="cart-drawer-footer" id="cartDrawerFooter" hidden></div>';

    document.body.appendChild(cartBackdrop);
    document.body.appendChild(cartDrawer);

    cartBackdrop.addEventListener("click", closeCart);
    qs("#cartCloseBtn", cartDrawer).addEventListener("click", closeCart);

    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && cartDrawer && !cartDrawer.hidden) closeCart();
    });

    cartDrawer.addEventListener("click", function (e) {
      var decBtn = e.target.closest("[data-cart-dec]");
      if (decBtn) {
        updateCartQuantity(Number(decBtn.dataset.cartDec), -1);
        return;
      }
      var incBtn = e.target.closest("[data-cart-inc]");
      if (incBtn) {
        updateCartQuantity(Number(incBtn.dataset.cartInc), 1);
        return;
      }
      var remBtn = e.target.closest("[data-cart-remove]");
      if (remBtn) {
        removeCartItem(Number(remBtn.dataset.cartRemove));
        return;
      }
      if (e.target.closest("#clearCartBtn")) {
        clearCart();
        notify("Cart cleared.");
      }
    });
  }

  function openCart() {
    ensureCartDrawer();
    renderCartDrawer();
    cartBackdrop.hidden = false;
    cartDrawer.hidden = false;
  }

  function closeCart() {
    if (!cartDrawer) return;
    cartBackdrop.hidden = true;
    cartDrawer.hidden = true;
  }

  function renderCartDrawer() {
    ensureCartDrawer();
    var cart = loadCart();
    var stats = getCartStats(cart);
    var body = qs("#cartDrawerBody", cartDrawer);
    var footer = qs("#cartDrawerFooter", cartDrawer);

    if (!cart.length) {
      body.innerHTML =
        '<div class="cart-empty">' +
        '  <i class="fa-solid fa-bag-shopping"></i>' +
        "  <h4>Your cart is empty</h4>" +
        '  <p class="para">Add delicious food from our menu to start your order.</p>' +
        '  <a href="menu.html" class="btn">Browse Menu</a>' +
        "</div>";
      footer.hidden = true;
      footer.innerHTML = "";
      return;
    }

    body.innerHTML =
      '<div class="cart-items">' +
      cart
        .map(function (item) {
          var lineTotal = item.priceNpr * item.quantity;
          return (
            '<div class="cart-item">' +
            '  <img src="' +
            escapeHtml(item.imageUrl) +
            '" alt="' +
            escapeHtml(item.name) +
            '">' +
            "  <div>" +
            '    <div class="cart-item-title">' +
            escapeHtml(item.name) +
            "</div>" +
            '    <div class="cart-item-price">' +
            formatMrp(item.priceNpr) +
            " each</div>" +
            '    <div class="cart-item-actions">' +
            '      <div class="qty-controls">' +
            '        <button type="button" class="qty-btn" data-cart-dec="' +
            item.menuItemId +
            '" aria-label="Decrease quantity">-</button>' +
            '        <span class="qty-count">' +
            item.quantity +
            "</span>" +
            '        <button type="button" class="qty-btn" data-cart-inc="' +
            item.menuItemId +
            '" aria-label="Increase quantity">+</button>' +
            "      </div>" +
            "      <strong>" +
            formatMrp(lineTotal) +
            "</strong>" +
            '      <button type="button" class="cart-remove-btn" data-cart-remove="' +
            item.menuItemId +
            '" aria-label="Remove item">' +
            '        <i class="fa-solid fa-trash"></i>' +
            "      </button>" +
            "    </div>" +
            "  </div>" +
            "</div>"
          );
        })
        .join("") +
      "</div>";

    footer.hidden = false;
    footer.innerHTML =
      '<div class="cart-totals-row"><span>Subtotal</span><span>' +
      formatMrp(stats.subtotalNpr) +
      "</span></div>" +
      '<div class="cart-totals-row"><span>Delivery Fee</span><span>' +
      (stats.deliveryFeeNpr === 0
        ? "Free (Orders " + formatMrp(FREE_DELIVERY_THRESHOLD_NPR) + "+)"
        : formatMrp(stats.deliveryFeeNpr)) +
      "</span></div>" +
      '<div class="cart-totals-row total"><span>Total</span><span>' +
      formatMrp(stats.totalNpr) +
      "</span></div>" +
      '<div class="cart-footer-actions">' +
      '  <a href="checkout.html" class="btn btn-block">Proceed to Checkout</a>' +
      '  <button type="button" class="btn-outline btn-sm" id="clearCartBtn">Clear Cart</button>' +
      "</div>";
  }

  function syncCartUI() {
    var cart = loadCart();
    var stats = getCartStats(cart);
    qsa(".cart-value").forEach(function (badge) {
      badge.textContent = String(stats.count);
    });
    if (cartDrawer && !cartDrawer.hidden) {
      renderCartDrawer();
    }
    if (page === "checkout") {
      renderCheckoutSummary();
      updateCheckoutQrPanel();
    }
    updateCardButtonCounts();
  }

  function updateCardButtonCounts() {
    var cart = loadCart();
    var qtyMap = {};
    cart.forEach(function (c) {
      qtyMap[c.menuItemId] = c.quantity;
    });
    qsa("[data-add-id]").forEach(function (btn) {
      var id = Number(btn.dataset.addId);
      var count = qtyMap[id] || 0;
      btn.textContent = count ? "Add Again (" + count + ")" : "Add to Cart";
    });
  }

  (function initCartTriggers() {
    qsa(".cart-icon").forEach(function (el) {
      el.addEventListener("click", function (e) {
        e.preventDefault();
        openCart();
      });
    });
    syncCartUI();
  })();

  /* ------------------------------------------------------------------
     3. MENU CARDS & CATEGORY RENDERING
  ------------------------------------------------------------------ */
  var catalogCache = [];

  function categoryIconClass(slug) {
    var map = {
      burgers: "fa-burger",
      pizza: "fa-pizza-slice",
      chicken: "fa-drumstick-bite",
      "pasta-rolls": "fa-utensils",
      drinks: "fa-glass-water",
    };
    return map[slug] || "fa-bowl-food";
  }

  function renderFoodCards(container, items) {
    if (!container) return;
    if (!items.length) {
      container.innerHTML = "";
      return;
    }

    var cart = loadCart();
    var qtyMap = {};
    cart.forEach(function (c) {
      qtyMap[c.menuItemId] = c.quantity;
    });

    container.innerHTML = items
      .map(function (item) {
        var inCartCount = qtyMap[item.id] || 0;
        return (
          '<article class="Order-card">' +
          '  <div class="card-top">' +
          '    <span class="card-badge">' +
          escapeHtml(item.categoryName) +
          "</span>" +
          '    <div class="card-image">' +
          '      <img src="' +
          escapeHtml(item.imageUrl) +
          '" alt="' +
          escapeHtml(item.name) +
          '" loading="lazy">' +
          "    </div>" +
          "    <h4>" +
          escapeHtml(item.name) +
          "</h4>" +
          '    <p class="card-desc">' +
          escapeHtml(item.description) +
          "</p>" +
          "  </div>" +
          '  <div class="card-bottom">' +
          '    <span class="price">' +
          formatMrp(item.priceNpr) +
          "</span>" +
          '    <button type="button" class="btn add-to-cart-btn" data-add-id="' +
          item.id +
          '">' +
          (inCartCount ? "Add Again (" + inCartCount + ")" : "Add to Cart") +
          "</button>" +
          "  </div>" +
          "</article>"
        );
      })
      .join("");
  }

  document.addEventListener("click", function (e) {
    var btn = e.target.closest("[data-add-id]");
    if (!btn) return;
    var itemId = Number(btn.dataset.addId);
    var item = catalogCache.find(function (entry) {
      return entry.id === itemId;
    });
    if (item) addToCart(item);
  });

  function initHomePage() {
    var catGrid = qs("#homeCategoriesGrid");
    var filterRow = qs("#homePopularFilters");
    var popularGrid = qs("#popularMenuGrid");
    if (!catGrid && !popularGrid) return;

    apiCall("/api/menu/categories").then(function (res) {
      if (!res.ok || !res.data.categories) {
        if (catGrid) catGrid.innerHTML = "<p>Unable to load categories.</p>";
        return;
      }
      var categories = res.data.categories;
      if (catGrid) {
        catGrid.innerHTML = categories
          .map(function (cat) {
            return (
              '<a href="menu.html?category=' +
              encodeURIComponent(cat.slug) +
              '" class="category-card">' +
              '  <div class="category-card-top">' +
              '    <span class="category-icon"><i class="fa-solid ' +
              categoryIconClass(cat.slug) +
              '"></i></span>' +
              '    <span class="category-count">' +
              cat.itemCount +
              " items</span>" +
              "  </div>" +
              "  <h3>" +
              escapeHtml(cat.name) +
              "</h3>" +
              "  <p>" +
              escapeHtml(cat.description) +
              "</p>" +
              "</a>"
            );
          })
          .join("");
      }
      if (filterRow) {
        filterRow.innerHTML =
          '<button type="button" class="filter-pill active" data-category="all">All Popular</button>' +
          categories
            .map(function (cat) {
              return (
                '<button type="button" class="filter-pill" data-category="' +
                escapeHtml(cat.slug) +
                '">' +
                escapeHtml(cat.name) +
                "</button>"
              );
            })
            .join("");
      }
    });

    function loadPopular(categorySlug) {
      var query = "/api/menu/items?popular=true";
      if (categorySlug && categorySlug !== "all") {
        query += "&category=" + encodeURIComponent(categorySlug);
      }
      apiCall(query).then(function (res) {
        if (!res.ok || !res.data.items) {
          popularGrid.innerHTML = "<p>Unable to load popular dishes.</p>";
          return;
        }
        catalogCache = res.data.items;
        if (!res.data.items.length) {
          popularGrid.innerHTML =
            '<div class="menu-empty"><p>No popular dishes in this category yet. <a href="menu.html?category=' +
            encodeURIComponent(categorySlug) +
            '" class="auth-link">Browse all dishes</a></p></div>';
          return;
        }
        renderFoodCards(popularGrid, res.data.items);
      });
    }

    loadPopular("all");

    if (filterRow) {
      filterRow.addEventListener("click", function (e) {
        var pill = e.target.closest(".filter-pill");
        if (!pill) return;
        qsa(".filter-pill", filterRow).forEach(function (p) {
          p.classList.remove("active");
        });
        pill.classList.add("active");
        loadPopular(pill.dataset.category || "all");
      });
    }
  }

  function initMenuPage() {
    var grid = qs("#fullMenuGrid");
    var filters = qs("#menuCategoryFilters");
    var searchInput = qs("#menuSearchInput");
    var emptyState = qs("#menuEmptyState");
    var resetBtn = qs("#resetMenuFiltersBtn");
    if (!grid) return;

    var params = new URLSearchParams(window.location.search);
    var activeCategory = params.get("category") || "all";
    var searchTerm = params.get("q") || "";
    if (searchInput && searchTerm) searchInput.value = searchTerm;

    function fetchMenuItems() {
      var parts = [];
      if (activeCategory && activeCategory !== "all") {
        parts.push("category=" + encodeURIComponent(activeCategory));
      }
      if (searchTerm.trim()) {
        parts.push("q=" + encodeURIComponent(searchTerm.trim()));
      }
      var url = "/api/menu/items" + (parts.length ? "?" + parts.join("&") : "");
      apiCall(url).then(function (res) {
        if (!res.ok || !res.data.items) {
          grid.innerHTML = "<p>Unable to load menu right now.</p>";
          return;
        }
        catalogCache = res.data.items;
        if (!res.data.items.length) {
          grid.innerHTML = "";
          if (emptyState) emptyState.hidden = false;
        } else {
          if (emptyState) emptyState.hidden = true;
          renderFoodCards(grid, res.data.items);
        }
      });
    }

    apiCall("/api/menu/categories").then(function (res) {
      if (!res.ok || !res.data.categories || !filters) return;
      filters.innerHTML =
        '<button type="button" class="filter-pill' +
        (activeCategory === "all" ? " active" : "") +
        '" data-category="all">All Items</button>' +
        res.data.categories
          .map(function (cat) {
            return (
              '<button type="button" class="filter-pill' +
              (activeCategory === cat.slug ? " active" : "") +
              '" data-category="' +
              escapeHtml(cat.slug) +
              '">' +
              escapeHtml(cat.name) +
              "</button>"
            );
          })
          .join("");
    });

    if (filters) {
      filters.addEventListener("click", function (e) {
        var pill = e.target.closest(".filter-pill");
        if (!pill) return;
        activeCategory = pill.dataset.category || "all";
        qsa(".filter-pill", filters).forEach(function (p) {
          p.classList.remove("active");
        });
        pill.classList.add("active");
        fetchMenuItems();
      });
    }

    var searchTimer = null;
    if (searchInput) {
      searchInput.addEventListener("input", function () {
        searchTerm = searchInput.value;
        clearTimeout(searchTimer);
        searchTimer = setTimeout(fetchMenuItems, 200);
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener("click", function () {
        activeCategory = "all";
        searchTerm = "";
        if (searchInput) searchInput.value = "";
        if (filters) {
          qsa(".filter-pill", filters).forEach(function (p) {
            p.classList.toggle("active", p.dataset.category === "all");
          });
        }
        fetchMenuItems();
      });
    }

    fetchMenuItems();
  }

  /* ------------------------------------------------------------------
     4. NEWSLETTER SUBSCRIPTION
  ------------------------------------------------------------------ */
  function initNewsletter() {
    var form = qs("#newsletterForm");
    if (!form) return;
    var input = qs("#newsletterEmail", form);
    var alertBox = qs("#newsletterAlert", form);
    var btn = qs("button[type=submit]", form);

    function showNewsletterAlert(type, msg) {
      alertBox.className = "alert-box alert alert-" + type;
      alertBox.textContent = msg;
      alertBox.hidden = false;
    }

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      alertBox.hidden = true;
      var email = (input.value || "").trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        showNewsletterAlert("error", "Enter a valid email address.");
        input.focus();
        return;
      }

      btn.disabled = true;
      var origLabel = btn.textContent;
      btn.textContent = "Subscribing...";

      apiCall("/api/newsletter/subscribe", "POST", { email: email }).then(
        function (res) {
          btn.disabled = false;
          btn.textContent = origLabel;
          showNewsletterAlert(
            res.ok ? "success" : "error",
            res.data.message || "Could not complete subscription.",
          );
          if (res.ok) input.value = "";
        },
      );
    });
  }

  /* ------------------------------------------------------------------
     5. CHECKOUT: LOYALTY REWARD + QR / GATEWAY / COD + PROOF UPLOAD
  ------------------------------------------------------------------ */
  var checkoutState = {
    paymentConfig: null,
    loyalty: null,
    selectedReward: null,
  };

  function computeCheckoutAmounts() {
    var cart = loadCart();
    var stats = getCartStats(cart);
    var redeemCheckbox = qs("#redeemRewardCheckbox");
    var useReward =
      Boolean(redeemCheckbox && redeemCheckbox.checked) &&
      checkoutState.selectedReward;
    var discountNpr = useReward
      ? Math.min(
          stats.subtotalNpr,
          Math.round(
            (stats.subtotalNpr *
              checkoutState.selectedReward.discountPercent) /
              100,
          ),
        )
      : 0;
    var finalPayableNpr = Math.max(0, stats.originalAmountNpr - discountNpr);
    return {
      cart: cart,
      subtotalNpr: stats.subtotalNpr,
      deliveryFeeNpr: stats.deliveryFeeNpr,
      originalAmountNpr: stats.originalAmountNpr,
      discountAmountNpr: discountNpr,
      finalPayableNpr: finalPayableNpr,
      redeemRewardId: useReward ? checkoutState.selectedReward.id : null,
    };
  }

  function getSelectedPaymentMethod() {
    var checked = qs('input[name="paymentMethod"]:checked');
    return checked ? checked.value : "esewa_qr";
  }

  function updateCheckoutQrPanel() {
    if (page !== "checkout") return;
    var method = getSelectedPaymentMethod();
    var panel = qs("#qrPaymentPanel");
    if (!panel) return;

    qsa(".payment-choice").forEach(function (card) {
      card.classList.toggle("active", card.dataset.methodCard === method);
    });

    var amounts = computeCheckoutAmounts();
    var payableEl = qs("#checkoutQrPayable");
    if (payableEl) {
      payableEl.textContent = "Payable: " + formatMrp(amounts.finalPayableNpr);
    }

    if (method !== "esewa_qr" && method !== "bank_qr") {
      panel.hidden = true;
      return;
    }

    panel.hidden = false;
    var cfgMap =
      (checkoutState.paymentConfig && checkoutState.paymentConfig.qrConfigs) ||
      {};
    var cfg = cfgMap[method] || {};

    var img = qs("#checkoutQrImage");
    var title = qs("#checkoutQrTitle");
    var bankEl = qs("#checkoutQrBank");
    var merchant = qs("#checkoutQrMerchant");
    var instructions = qs("#checkoutQrInstructions");

    if (img && cfg.qrImagePath) {
      img.src = apiOrigin() + cfg.qrImagePath + "?t=" + Date.now();
    }
    if (title) {
      title.textContent =
        method === "esewa_qr"
          ? "eSewa Official Merchant QR"
          : (cfg.bankName || "Bank") + " QR Payment";
    }
    if (bankEl) {
      bankEl.textContent =
        method === "esewa_qr"
          ? "Provider: " + (cfg.bankName || "eSewa Wallet")
          : "Bank: " + (cfg.bankName || "Merchant Bank");
    }
    if (merchant) {
      merchant.textContent =
        "Merchant: " +
        (cfg.merchantName || "Khaja Adda") +
        (cfg.accountLabel ? " (" + cfg.accountLabel + ")" : "");
    }
    if (instructions) {
      instructions.textContent =
        cfg.instructions ||
        "Scan this QR code, pay the exact NPR amount, and upload your proof screenshot.";
    }
  }

  function openQrZoomModal(method, cfg, payableAmountNpr) {
    var backdrop = document.createElement("div");
    backdrop.className = "info-modal-backdrop no-print";
    var src = cfg && cfg.qrImagePath ? apiOrigin() + cfg.qrImagePath + "?t=" + Date.now() : "";
    backdrop.innerHTML =
      '<div class="info-modal" role="dialog" aria-modal="true" style="text-align:center;">' +
      '  <div class="info-modal-head">' +
      "    <h3>" +
      escapeHtml(
        method === "esewa_qr"
          ? "eSewa Merchant QR"
          : (cfg && cfg.bankName ? cfg.bankName + " QR" : "Bank QR"),
      ) +
      "</h3>" +
      '    <button type="button" class="cart-close-btn" aria-label="Close">&times;</button>' +
      "  </div>" +
      '  <div class="qr-zoom-box">' +
      (src
        ? '<img src="' + escapeHtml(src) + '" alt="Merchant QR Code" style="max-width:340px;width:100%;border-radius:0.8rem;border:1px solid #eee;padding:0.5rem;background:#fff;">'
        : "<p>QR code not configured.</p>") +
      "  </div>" +
      (payableAmountNpr !== undefined && payableAmountNpr !== null
        ? '<div class="payable-callout" style="margin-top:0.85rem;">Pay Exact Amount: ' +
          formatMrp(payableAmountNpr) +
          "</div>"
        : "") +
      '<p style="font-size:0.96rem;margin-top:0.5rem;"><strong>Merchant:</strong> ' +
      escapeHtml((cfg && cfg.merchantName) || "Khaja Adda") +
      (cfg && cfg.accountLabel ? " (" + escapeHtml(cfg.accountLabel) + ")" : "") +
      "</p>" +
      (cfg && cfg.instructions
        ? '<p style="font-size:0.9rem;color:#555;margin-top:0.35rem;">' +
          escapeHtml(cfg.instructions) +
          "</p>"
        : "") +
      "</div>";
    document.body.appendChild(backdrop);
    qs(".cart-close-btn", backdrop).addEventListener("click", function () {
      backdrop.remove();
    });
    backdrop.addEventListener("click", function (ev) {
      if (ev.target === backdrop) backdrop.remove();
    });
  }

  function renderCheckoutSummary() {
    var box = qs("#checkoutSummaryBody");
    var submitBtn = qs("#placeOrderBtn");
    if (!box) return;

    var amounts = computeCheckoutAmounts();
    if (!amounts.cart.length) {
      box.innerHTML =
        '<div class="cart-empty">' +
        '  <i class="fa-solid fa-bag-shopping"></i>' +
        "  <h4>Your cart is empty</h4>" +
        '  <p class="para">Add items from the menu before checking out.</p>' +
        '  <a href="menu.html" class="btn">Browse Menu</a>' +
        "</div>";
      if (submitBtn) submitBtn.disabled = true;
      return;
    }

    if (submitBtn) submitBtn.disabled = false;

    var minEligible =
      checkoutState.loyalty && checkoutState.loyalty.settings
        ? checkoutState.loyalty.settings.minOrderAmountNpr
        : 5000;
    var earnsToken = amounts.finalPayableNpr >= minEligible;
    var methodLabel = paymentMethodLabel(getSelectedPaymentMethod());

    box.innerHTML =
      '<div class="summary-items">' +
      amounts.cart
        .map(function (item) {
          return (
            '<div class="summary-item-row">' +
            "  <span>" +
            item.quantity +
            " &times; " +
            escapeHtml(item.name) +
            "</span>" +
            "  <strong>" +
            formatMrp(item.priceNpr * item.quantity) +
            "</strong>" +
            "</div>"
          );
        })
        .join("") +
      "</div>" +
      '<div class="cart-totals-row"><span>Order Subtotal</span><span>' +
      formatMrp(amounts.subtotalNpr) +
      "</span></div>" +
      '<div class="cart-totals-row"><span>Delivery Charge</span><span>' +
      (amounts.deliveryFeeNpr === 0
        ? "Free"
        : formatMrp(amounts.deliveryFeeNpr)) +
      "</span></div>" +
      (amounts.discountAmountNpr > 0
        ? '<div class="cart-totals-row" style="color:#1b5e20;font-weight:700;"><span>Loyalty Reward (' +
          checkoutState.selectedReward.discountPercent +
          "% off)</span><span>- " +
          formatMrp(amounts.discountAmountNpr) +
          "</span></div>"
        : "") +
      '<div class="cart-totals-row"><span>Payment Method</span><strong>' +
      escapeHtml(methodLabel) +
      "</strong></div>" +
      '<div class="cart-totals-row total"><span>Final Payable Amount</span><span>' +
      formatMrp(amounts.finalPayableNpr) +
      "</span></div>" +
      '<div style="margin-top:0.85rem;font-size:0.93rem;color:#555;">' +
      (earnsToken
        ? '<span class="token-pill"><i class="fa-solid fa-coins"></i> Eligible for +1 Loyalty Token once completed &amp; paid!</span>'
        : "Orders of " +
          formatMrp(minEligible) +
          " or more earn 1 Loyalty Token after completion &amp; payment confirmation.") +
      "</div>";
  }

  function submitEsewaGatewayForm(formUrl, fields) {
    var f = document.createElement("form");
    f.method = "POST";
    f.action = formUrl;
    Object.keys(fields).forEach(function (key) {
      var input = document.createElement("input");
      input.type = "hidden";
      input.name = key;
      input.value = fields[key];
      f.appendChild(input);
    });
    document.body.appendChild(f);
    f.submit();
  }

  function initCheckoutPage() {
    if (page !== "checkout") return;
    var form = qs("#checkoutForm");
    if (!form) return;

    renderCheckoutSummary();

    Promise.all([
      apiCall("/api/payments/config"),
      window.khajaAuth && window.khajaAuth.sessionReady
        ? window.khajaAuth.sessionReady
        : Promise.resolve(null),
    ]).then(function (results) {
      var cfgRes = results[0];
      var user = results[1];
      if (cfgRes.ok) {
        checkoutState.paymentConfig = cfgRes.data;
        var gwChoice = qs("#esewaGatewayChoice");
        if (gwChoice) gwChoice.hidden = !cfgRes.data.esewaGatewayEnabled;
      }
      updateCheckoutQrPanel();

      if (!user) return;
      if (!form.elements.customerName.value && user.fullName) {
        form.elements.customerName.value = user.fullName;
      }
      if (!form.elements.customerPhone.value && user.phone) {
        form.elements.customerPhone.value = user.phone;
      }

      apiCall("/api/loyalty/me").then(function (loyRes) {
        if (!loyRes.ok) return;
        checkoutState.loyalty = loyRes.data;
        var banner = qs("#checkoutLoyaltyBanner");
        if (banner) {
          banner.hidden = false;
          banner.innerHTML =
            '<div class="loyalty-head">' +
            "  <strong>Loyalty Progress: " +
            loyRes.data.progressDisplayCount +
            " / " +
            loyRes.data.tokensRequired +
            " Tokens</strong>" +
            '  <span class="token-pill">' +
            loyRes.data.availableRewards.length +
            " Unlocked</span>" +
            "</div>" +
            '<p style="font-size:0.93rem;margin-top:0.35rem;">' +
            (loyRes.data.availableRewards.length
              ? "You have an unlocked " +
                loyRes.data.availableRewards[0].discountPercent +
                "% discount reward ready to redeem!"
              : "Earn " +
                loyRes.data.tokensNeeded +
                " more token(s) (" +
                formatMrp(loyRes.data.settings.minOrderAmountNpr) +
                "+ completed orders) to unlock " +
                loyRes.data.settings.discountPercent +
                "% off.") +
            "</p>";
        }

        if (loyRes.data.availableRewards.length) {
          checkoutState.selectedReward = loyRes.data.availableRewards[0];
          var redeemWrap = qs("#checkoutLoyaltyRedeemWrap");
          var lbl = qs("#redeemRewardLabel");
          var meta = qs("#redeemRewardMeta");
          var selectWrap = qs("#redeemRewardSelectWrap");
          var selectEl = qs("#redeemRewardSelect");
          if (redeemWrap) redeemWrap.hidden = false;

          function syncSelectedRewardText() {
            if (!checkoutState.selectedReward) return;
            if (lbl) {
              lbl.textContent =
                "Redeem " +
                checkoutState.selectedReward.discountPercent +
                "% Loyalty Discount (" +
                checkoutState.selectedReward.rewardCode +
                ")";
            }
            if (meta) {
              meta.textContent =
                "Single-use reward valid on this order's subtotal.";
            }
          }

          if (selectWrap && selectEl && loyRes.data.availableRewards.length > 1) {
            selectWrap.hidden = false;
            selectEl.innerHTML = loyRes.data.availableRewards
              .map(function (rw) {
                return (
                  '<option value="' +
                  rw.id +
                  '">' +
                  escapeHtml(rw.rewardCode) +
                  " (" +
                  rw.discountPercent +
                  "% off)</option>"
                );
              })
              .join("");
            selectEl.addEventListener("change", function () {
              var chosenId = Number(selectEl.value);
              var found = loyRes.data.availableRewards.find(function (rw) {
                return rw.id === chosenId;
              });
              if (found) {
                checkoutState.selectedReward = found;
                syncSelectedRewardText();
                renderCheckoutSummary();
                updateCheckoutQrPanel();
              }
            });
          }
          syncSelectedRewardText();
        }
        renderCheckoutSummary();
        updateCheckoutQrPanel();
      });
    });

    function triggerQrZoom() {
      var method = getSelectedPaymentMethod();
      if (method !== "esewa_qr" && method !== "bank_qr") return;
      var cfgMap =
        (checkoutState.paymentConfig && checkoutState.paymentConfig.qrConfigs) ||
        {};
      var amounts = computeCheckoutAmounts();
      openQrZoomModal(method, cfgMap[method] || {}, amounts.finalPayableNpr);
    }

    var qrImg = qs("#checkoutQrImage");
    var enlargeQrBtn = qs("#enlargeQrBtn");
    if (qrImg) qrImg.addEventListener("click", triggerQrZoom);
    if (enlargeQrBtn) enlargeQrBtn.addEventListener("click", triggerQrZoom);

    var proofInputEl = qs("#paymentProofInput");
    var previewWrap = qs("#checkoutProofPreviewWrap");
    var previewImg = qs("#checkoutProofPreview");
    var clearProofBtn = qs("#clearProofBtn");

    function resetProofPreview() {
      if (proofInputEl) proofInputEl.value = "";
      if (previewWrap) previewWrap.hidden = true;
      if (previewImg) previewImg.removeAttribute("src");
    }

    if (proofInputEl) {
      proofInputEl.addEventListener("change", function () {
        var proofErrEl = qs("#proofError");
        if (proofErrEl) proofErrEl.textContent = "";
        var file = proofInputEl.files && proofInputEl.files[0];
        if (!file) {
          resetProofPreview();
          return;
        }
        var allowed = ["image/jpeg", "image/png", "image/webp"];
        if (allowed.indexOf(file.type) === -1) {
          if (proofErrEl) proofErrEl.textContent = "Only JPG, PNG, or WEBP images are allowed.";
          resetProofPreview();
          return;
        }
        if (file.size > 5 * 1024 * 1024) {
          if (proofErrEl) proofErrEl.textContent = "Image is too large (max 5 MB).";
          resetProofPreview();
          return;
        }
        if (previewImg && previewWrap) {
          var reader = new FileReader();
          reader.onload = function (ev) {
            previewImg.src = ev.target.result;
            previewWrap.hidden = false;
          };
          reader.readAsDataURL(file);
        }
      });
    }
    if (clearProofBtn) {
      clearProofBtn.addEventListener("click", resetProofPreview);
    }

    qsa('input[name="paymentMethod"]', form).forEach(function (radio) {
      radio.addEventListener("change", function () {
        renderCheckoutSummary();
        updateCheckoutQrPanel();
      });
    });

    var redeemCb = qs("#redeemRewardCheckbox");
    if (redeemCb) {
      redeemCb.addEventListener("change", function () {
        renderCheckoutSummary();
        updateCheckoutQrPanel();
      });
    }

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var alertBox = qs(".alert-box", form);
      if (alertBox) alertBox.hidden = true;

      [
        "customerName",
        "customerPhone",
        "deliveryAddress",
        "transactionId",
        "proof",
      ].forEach(function (name) {
        var errEl = qs("#" + name + "Error");
        if (errEl) errEl.textContent = "";
        if (form.elements[name])
          form.elements[name].classList.remove("invalid");
      });

      var amounts = computeCheckoutAmounts();
      if (!amounts.cart.length) {
        if (alertBox) {
          alertBox.className = "alert-box alert alert-error";
          alertBox.textContent = "Your cart is empty.";
          alertBox.hidden = false;
        }
        return;
      }

      var method = getSelectedPaymentMethod();
      var proofInput = qs("#paymentProofInput");
      var txValue = form.elements.transactionId
        ? form.elements.transactionId.value.trim()
        : "";
      var hasFile = Boolean(proofInput && proofInput.files && proofInput.files[0]);

      if (method === "esewa_qr" || method === "bank_qr") {
        if (hasFile && !txValue) {
          var txErr = qs("#transactionIdError");
          if (txErr) txErr.textContent = "Transaction ID is required when uploading payment proof.";
          if (form.elements.transactionId) {
            form.elements.transactionId.classList.add("invalid");
            form.elements.transactionId.focus();
          }
          return;
        }
        if (txValue && !hasFile) {
          var pErr = qs("#proofError");
          if (pErr) pErr.textContent = "Please upload your payment proof screenshot.";
          if (proofInput) proofInput.focus();
          return;
        }
      }

      var submitBtn = qs("#placeOrderBtn");
      var origText = submitBtn.textContent;
      submitBtn.disabled = true;
      submitBtn.textContent = "Placing order...";

      var requestPromise;
      if (
        (method === "esewa_qr" || method === "bank_qr") &&
        (hasFile || txValue)
      ) {
        var fd = new FormData();
        fd.append("customerName", form.elements.customerName.value);
        fd.append("customerPhone", form.elements.customerPhone.value);
        fd.append("deliveryAddress", form.elements.deliveryAddress.value);
        fd.append("deliveryNotes", form.elements.deliveryNotes.value);
        fd.append("paymentMethod", method);
        fd.append("transactionId", txValue);
        if (amounts.redeemRewardId) {
          fd.append("redeemRewardId", String(amounts.redeemRewardId));
        }
        fd.append(
          "items",
          JSON.stringify(
            amounts.cart.map(function (c) {
              return { menuItemId: c.menuItemId, quantity: c.quantity };
            }),
          ),
        );
        if (hasFile) fd.append("proof", proofInput.files[0]);
        requestPromise = formDataCall("/api/orders", fd);
      } else {
        requestPromise = apiCall("/api/orders", "POST", {
          customerName: form.elements.customerName.value,
          customerPhone: form.elements.customerPhone.value,
          deliveryAddress: form.elements.deliveryAddress.value,
          deliveryNotes: form.elements.deliveryNotes.value,
          paymentMethod: method,
          redeemRewardId: amounts.redeemRewardId,
          items: amounts.cart.map(function (c) {
            return { menuItemId: c.menuItemId, quantity: c.quantity };
          }),
        });
      }

      requestPromise.then(function (res) {
        submitBtn.disabled = false;
        submitBtn.textContent = origText;

        if (!res.ok) {
          if (res.status === 401) {
            window.location.href = "login.html?next=checkout.html";
            return;
          }
          if (alertBox) {
            alertBox.className = "alert-box alert alert-error";
            alertBox.textContent =
              res.data.message || "Could not place your order.";
            alertBox.hidden = false;
          }
          var errs = (res.data && res.data.errors) || {};
          Object.keys(errs).forEach(function (field) {
            var errEl = qs("#" + field + "Error");
            if (errEl) errEl.textContent = errs[field];
            if (form.elements[field])
              form.elements[field].classList.add("invalid");
          });
          return;
        }

        clearCart();
        var order = res.data.order;

        if (method === "esewa_gateway" && order.paymentId) {
          apiCall("/api/payments/" + order.paymentId + "/esewa/initiate", "POST")
            .then(function (gwRes) {
              if (gwRes.ok && gwRes.data && gwRes.data.formUrl) {
                submitEsewaGatewayForm(gwRes.data.formUrl, gwRes.data.fields);
                return;
              }
              showConfirmation(order);
            });
          return;
        }

        showConfirmation(order);
      });
    });

    function showConfirmation(order) {
      qs("#checkoutContainer").hidden = true;
      var card = qs("#orderConfirmationCard");
      qs("#confirmedOrderNumber").textContent = "Order #" + order.orderNumber;
      qs("#confirmedOrderMeta").textContent =
        "Delivering to " +
        order.customerName +
        " (" +
        order.customerPhone +
        ") at " +
        order.deliveryAddress +
        " — Method: " +
        paymentMethodLabel(order.paymentMethod) +
        " — Payment Status: " +
        order.paymentStatus +
        (order.transactionId ? " (Tx ID: " + order.transactionId + ")" : "");
      qs("#confirmedOrderItems").innerHTML = order.items
        .map(function (item) {
          return (
            '<div class="summary-item-row">' +
            "  <span>" +
            item.quantity +
            " &times; " +
            escapeHtml(item.itemName) +
            " (" +
            formatMrp(item.unitPriceNpr) +
            " each)</span>" +
            "  <strong>" +
            formatMrp(item.lineTotalNpr) +
            "</strong>" +
            "</div>"
          );
        })
        .join("");
      qs("#confirmedOrderTotals").innerHTML =
        '<div class="cart-totals-row"><span>Original Amount</span><span>' +
        formatMrp(order.originalAmountNpr) +
        "</span></div>" +
        (order.discountAmountNpr > 0
          ? '<div class="cart-totals-row" style="color:#1b5e20;font-weight:700;"><span>Loyalty Discount</span><span>- ' +
            formatMrp(order.discountAmountNpr) +
            "</span></div>"
          : "") +
        '<div class="cart-totals-row total"><span>Final Payable (' +
        escapeHtml(order.paymentStatus) +
        ")</span><span>" +
        formatMrp(order.totalNpr) +
        "</span></div>";
      card.hidden = false;

      var printBtn = qs("#printConfirmReceiptBtn");
      if (printBtn) {
        printBtn.onclick = function () {
          window.print();
        };
      }
      var viewReceiptBtn = qs("#viewConfirmReceiptBtn");
      if (viewReceiptBtn) {
        viewReceiptBtn.onclick = function () {
          openReceiptModal(order.id);
        };
      }
    }
  }

  /* ------------------------------------------------------------------
     6. CUSTOMER DASHBOARD: LOYALTY + ORDERS + PAYMENT HISTORY + RECEIPT
  ------------------------------------------------------------------ */
  function buildReceiptHtmlDocument(r) {
    return (
      '<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><title>Receipt #' +
      escapeHtml(r.orderNumber) +
      ' | Khaja Adda</title><style>body{font-family:Arial,sans-serif;max-width:640px;margin:2rem auto;padding:1.5rem;color:#212121;}h1{margin:0 0 0.25rem;color:#212121;}hr{border:none;border-top:1px dashed #bbb;margin:1rem 0;}.row{display:flex;justify-content:space-between;margin:0.4rem 0;}.total{font-weight:700;font-size:1.15rem;border-top:2px solid #212121;padding-top:0.5rem;margin-top:0.6rem;}</style></head><body>' +
      "<h1>Khaja Adda — Official Receipt</h1>" +
      "<p><strong>Order #:</strong> " +
      escapeHtml(r.orderNumber) +
      "<br><strong>Date:</strong> " +
      escapeHtml(new Date(r.createdAt).toLocaleString()) +
      "<br><strong>Customer:</strong> " +
      escapeHtml(r.customerName) +
      " (" +
      escapeHtml(r.customerPhone) +
      ")<br><strong>Address:</strong> " +
      escapeHtml(r.deliveryAddress) +
      "<br><strong>Payment Method:</strong> " +
      escapeHtml(paymentMethodLabel(r.paymentMethod)) +
      "<br><strong>Payment Status:</strong> " +
      escapeHtml(r.paymentStatus) +
      (r.transactionId
        ? "<br><strong>Transaction ID:</strong> " + escapeHtml(r.transactionId)
        : "") +
      (r.verifiedAt
        ? "<br><strong>Verified At:</strong> " +
          escapeHtml(new Date(r.verifiedAt).toLocaleString())
        : "") +
      "</p><hr>" +
      r.items
        .map(function (it) {
          return (
            '<div class="row"><span>' +
            it.quantity +
            " &times; " +
            escapeHtml(it.itemName) +
            " (" +
            formatMrp(it.unitPriceNpr) +
            ")</span><strong>" +
            formatMrp(it.lineTotalNpr) +
            "</strong></div>"
          );
        })
        .join("") +
      "<hr>" +
      '<div class="row"><span>Subtotal</span><span>' +
      formatMrp(r.subtotalNpr) +
      "</span></div>" +
      '<div class="row"><span>Delivery Fee</span><span>' +
      (r.deliveryFeeNpr === 0 ? "Free" : formatMrp(r.deliveryFeeNpr)) +
      "</span></div>" +
      (r.discountAmountNpr > 0
        ? '<div class="row" style="color:#1b5e20;"><span>Loyalty Reward (' +
          escapeHtml(r.redeemedRewardCode || "") +
          ")</span><span>- " +
          formatMrp(r.discountAmountNpr) +
          "</span></div>"
        : "") +
      '<div class="row total"><span>Final Total</span><span>' +
      formatMrp(r.totalNpr) +
      "</span></div>" +
      '<p style="margin-top:1.5rem;font-size:0.85rem;color:#555;">Thank you for ordering with Khaja Adda! All prices in NPR (MRP).</p></body></html>'
    );
  }

  function openReceiptModal(orderId) {
    apiCall("/api/orders/" + orderId + "/receipt").then(function (res) {
      if (!res.ok || !res.data.receipt) {
        notify("Could not load receipt.");
        return;
      }
      var r = res.data.receipt;
      var backdrop = document.createElement("div");
      backdrop.className = "info-modal-backdrop receipt-modal-backdrop";
      backdrop.innerHTML =
        '<div class="info-modal" id="receiptPrintArea" role="dialog" aria-modal="true">' +
        '  <div class="info-modal-head">' +
        "    <h3>Khaja Adda Receipt #" +
        escapeHtml(r.orderNumber) +
        "</h3>" +
        '    <button type="button" class="cart-close-btn no-print" aria-label="Close">&times;</button>' +
        "  </div>" +
        '  <div class="info-modal-body">' +
        (r.paymentStatus === "Paid"
          ? '<div class="alert alert-success" style="margin-bottom:0.85rem;"><strong>Payment Confirmed!</strong>' +
            (r.verifiedAt
              ? " Verified on " + escapeHtml(new Date(r.verifiedAt).toLocaleString())
              : "") +
            "</div>"
          : "") +
        "    <p><strong>Customer:</strong> " +
        escapeHtml(r.customerName) +
        " (" +
        escapeHtml(r.customerPhone) +
        ")</p>" +
        "    <p><strong>Address:</strong> " +
        escapeHtml(r.deliveryAddress) +
        "</p>" +
        "    <p><strong>Date:</strong> " +
        escapeHtml(new Date(r.createdAt).toLocaleString()) +
        "</p>" +
        "    <p><strong>Payment:</strong> " +
        escapeHtml(paymentMethodLabel(r.paymentMethod)) +
        " — <strong>" +
        escapeHtml(r.paymentStatus) +
        "</strong>" +
        (r.transactionId ? " (Tx: " + escapeHtml(r.transactionId) + ")" : "") +
        "</p>" +
        '    <hr style="margin:0.8rem 0;border:none;border-top:1px dashed #ccc;">' +
        r.items
          .map(function (it) {
            return (
              '<div class="summary-item-row"><span>' +
              it.quantity +
              " &times; " +
              escapeHtml(it.itemName) +
              " (" +
              formatMrp(it.unitPriceNpr) +
              ")</span><strong>" +
              formatMrp(it.lineTotalNpr) +
              "</strong></div>"
            );
          })
          .join("") +
        '    <hr style="margin:0.8rem 0;border:none;border-top:1px dashed #ccc;">' +
        '    <div class="cart-totals-row"><span>Subtotal</span><span>' +
        formatMrp(r.subtotalNpr) +
        "</span></div>" +
        '    <div class="cart-totals-row"><span>Delivery Fee</span><span>' +
        (r.deliveryFeeNpr === 0 ? "Free" : formatMrp(r.deliveryFeeNpr)) +
        "</span></div>" +
        (r.discountAmountNpr > 0
          ? '<div class="cart-totals-row" style="color:#1b5e20;"><span>Loyalty Reward (' +
            escapeHtml(r.redeemedRewardCode || "") +
            ")</span><span>- " +
            formatMrp(r.discountAmountNpr) +
            "</span></div>"
          : "") +
        '    <div class="cart-totals-row total"><span>Final Total</span><span>' +
        formatMrp(r.totalNpr) +
        "</span></div>" +
        '    <div class="flex gap-2 mt-one-half no-print">' +
        '      <button type="button" class="btn" id="receiptPrintNowBtn"><i class="fa-solid fa-print"></i> Print / Save PDF</button>' +
        '      <button type="button" class="btn-outline" id="receiptDownloadBtn"><i class="fa-solid fa-download"></i> Download Receipt</button>' +
        "    </div>" +
        "  </div>" +
        "</div>";
      document.body.appendChild(backdrop);

      qs("#receiptPrintNowBtn", backdrop).addEventListener("click", function () {
        document.body.classList.add("printing-receipt");
        var cleanup = function () {
          document.body.classList.remove("printing-receipt");
          window.removeEventListener("afterprint", cleanup);
        };
        window.addEventListener("afterprint", cleanup);
        window.print();
        setTimeout(cleanup, 1000);
      });
      qs("#receiptDownloadBtn", backdrop).addEventListener("click", function () {
        var htmlDoc = buildReceiptHtmlDocument(r);
        var blob = new Blob([htmlDoc], { type: "text/html;charset=utf-8" });
        var url = URL.createObjectURL(blob);
        var a = document.createElement("a");
        a.href = url;
        a.download = "KhajaAdda-Receipt-" + r.orderNumber + ".html";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(function () {
          URL.revokeObjectURL(url);
        }, 1000);
      });
      qs(".cart-close-btn", backdrop).addEventListener("click", function () {
        backdrop.remove();
      });
      backdrop.addEventListener("click", function (ev) {
        if (ev.target === backdrop) backdrop.remove();
      });
    });
  }

  function renderLoyaltyDashboard(loy) {
    var box = qs("#customerLoyaltyDashboard");
    var histBox = qs("#customerLoyaltyHistoryContainer");
    if (!box) return;

    var required = loy.tokensRequired || 6;
    var active = loy.currentCycleTokens || 0;
    var pct = Math.min(100, Math.round((loy.progressDisplayCount / required) * 100));

    var slotsHtml = "";
    for (var i = 1; i <= required; i++) {
      var filled = i <= loy.progressDisplayCount;
      slotsHtml +=
        '<div class="token-slot' +
        (filled ? " filled" : "") +
        '">' +
        (filled
          ? '<i class="fa-solid fa-coins"></i> #' + i
          : '<i class="fa-regular fa-circle"></i> #' + i) +
        "</div>";
    }

    var rewardsBanner = loy.availableRewards.length
      ? loy.availableRewards
          .map(function (rw) {
            return (
              '<div class="reward-banner">' +
              "  <div>" +
              "    <strong>Unlocked " +
              rw.discountPercent +
              "% Discount Reward (" +
              escapeHtml(rw.rewardCode) +
              ")</strong>" +
              '    <div style="font-size:0.9rem;">Single-use reward ready for your next order!</div>' +
              "  </div>" +
              '  <a href="checkout.html" class="btn btn-sm">Redeem at Checkout</a>' +
              "</div>"
            );
          })
          .join("")
      : "";

    box.innerHTML =
      '<div class="loyalty-head">' +
      "  <div>" +
      '    <h2 style="font-size:1.65rem;">Loyalty Token Progress (' +
      loy.progressDisplayCount +
      " / " +
      required +
      ")</h2>" +
      '    <p style="font-size:0.98rem;margin-top:0.25rem;">Earn 1 token for every completed &amp; paid order of <strong>' +
      formatMrp(loy.settings.minOrderAmountNpr) +
      "</strong> or more. Collect " +
      required +
      " tokens to unlock <strong>" +
      loy.settings.discountPercent +
      "% off</strong>!</p>" +
      "  </div>" +
      '  <span class="token-pill"><i class="fa-solid fa-award"></i> Total Earned: ' +
      loy.totalTokensEarned +
      "</span>" +
      "</div>" +
      '<div class="token-slots">' +
      slotsHtml +
      "</div>" +
      '<div class="progress-track"><div class="progress-fill" style="width:' +
      pct +
      '%;"></div></div>' +
      '<p style="font-size:0.95rem;margin-top:0.65rem;">' +
      (active === 0 && loy.availableRewards.length > 0
        ? "<strong>Reward unlocked!</strong> Redeem your " +
          loy.settings.discountPercent +
          "% reward at checkout, and complete <strong>" +
          loy.tokensNeeded +
          "</strong> more eligible order(s) of " +
          formatMrp(loy.settings.minOrderAmountNpr) +
          "+ for your next reward."
        : "<strong>" +
          loy.tokensNeeded +
          "</strong> more eligible order(s) of " +
          formatMrp(loy.settings.minOrderAmountNpr) +
          "+ needed for your next " +
          loy.settings.discountPercent +
          "% reward.") +
      "</p>" +
      rewardsBanner;

    if (histBox) {
      var tokenRows = loy.tokenHistory.length
        ? loy.tokenHistory
            .map(function (t) {
              return (
                "<tr>" +
                "<td>#" +
                escapeHtml(t.orderNumber) +
                "</td>" +
                "<td>+" +
                t.tokensEarned +
                " Token</td>" +
                "<td>" +
                formatMrp(t.eligibleAmountNpr) +
                "</td>" +
                "<td>" +
                escapeHtml(t.note) +
                "</td>" +
                "<td>" +
                escapeHtml(new Date(t.createdAt).toLocaleString()) +
                "</td>" +
                "</tr>"
              );
            })
            .join("")
        : '<tr><td colspan="5">No loyalty tokens earned yet.</td></tr>';

      var rewardRows = loy.rewardHistory.length
        ? loy.rewardHistory
            .map(function (r) {
              return (
                "<tr>" +
                "<td><strong>" +
                escapeHtml(r.rewardCode) +
                "</strong></td>" +
                "<td>" +
                r.discountPercent +
                "% Off</td>" +
                '<td><span class="status-badge">' +
                escapeHtml(r.status) +
                "</span></td>" +
                "<td>" +
                escapeHtml(new Date(r.unlockedAt).toLocaleDateString()) +
                "</td>" +
                "<td>" +
                (r.redeemedAt
                  ? escapeHtml(new Date(r.redeemedAt).toLocaleString())
                  : r.expiresAt
                    ? "Expires " +
                      escapeHtml(new Date(r.expiresAt).toLocaleDateString())
                    : "-") +
                "</td>" +
                "</tr>"
              );
            })
            .join("")
        : '<tr><td colspan="5">No rewards unlocked yet.</td></tr>';

      var redemptionRows =
        loy.redemptionHistory && loy.redemptionHistory.length
          ? loy.redemptionHistory
              .map(function (rd) {
                return (
                  "<tr>" +
                  "<td><strong>" +
                  escapeHtml(rd.rewardCode) +
                  "</strong></td>" +
                  "<td>#" +
                  escapeHtml(rd.orderNumber) +
                  "</td>" +
                  "<td>" +
                  formatMrp(rd.originalAmountNpr) +
                  "</td>" +
                  '<td style="color:#1b5e20;font-weight:700;">- ' +
                  formatMrp(rd.discountAmountNpr) +
                  "</td>" +
                  "<td><strong>" +
                  formatMrp(rd.finalAmountNpr) +
                  "</strong></td>" +
                  "<td>" +
                  escapeHtml(new Date(rd.redeemedAt).toLocaleString()) +
                  "</td>" +
                  "</tr>"
                );
              })
              .join("")
          : '<tr><td colspan="6">No rewards redeemed yet.</td></tr>';

      histBox.innerHTML =
        '<h3 style="font-size:1.35rem;margin-bottom:0.7rem;">Token History</h3>' +
        '<div class="table-wrap" style="margin-bottom:1.5rem;"><table class="data-table"><thead><tr><th>Order</th><th>Tokens</th><th>Order Total</th><th>Note</th><th>Date</th></tr></thead><tbody>' +
        tokenRows +
        "</tbody></table></div>" +
        '<h3 style="font-size:1.35rem;margin-bottom:0.7rem;">Reward History</h3>' +
        '<div class="table-wrap" style="margin-bottom:1.5rem;"><table class="data-table"><thead><tr><th>Code</th><th>Discount</th><th>Status</th><th>Unlocked</th><th>Redeemed / Expiry</th></tr></thead><tbody>' +
        rewardRows +
        "</tbody></table></div>" +
        '<h3 style="font-size:1.35rem;margin-bottom:0.7rem;">Reward Redemptions</h3>' +
        '<div class="table-wrap"><table class="data-table"><thead><tr><th>Reward Code</th><th>Order</th><th>Original</th><th>Discount Saved</th><th>Final Paid</th><th>Redeemed At</th></tr></thead><tbody>' +
        redemptionRows +
        "</tbody></table></div>";
    }
  }

  function initOrdersPage() {
    if (page !== "orders") return;
    var container = qs("#ordersContainer");
    var paymentsBox = qs("#customerPaymentsContainer");
    if (!container) return;

    var ordersPaymentConfig = null;
    var urlParams = new URLSearchParams(window.location.search);
    var callbackBanner = qs("#ordersCallbackBanner");
    if (callbackBanner) {
      var payOutcome = urlParams.get("payment");
      if (payOutcome === "paid") {
        callbackBanner.className = "alert alert-success no-print";
        callbackBanner.innerHTML =
          "<strong>Payment Confirmed!</strong> Your eSewa payment was verified successfully.";
        callbackBanner.hidden = false;
      } else if (payOutcome === "failed") {
        callbackBanner.className = "alert alert-error no-print";
        callbackBanner.innerHTML =
          "<strong>Payment Not Completed:</strong> Your eSewa payment was cancelled or failed verification. You can retry below.";
        callbackBanner.hidden = false;
      }
    }

    qsa("[data-cust-tab]").forEach(function (tabBtn) {
      tabBtn.addEventListener("click", function () {
        var target = tabBtn.dataset.custTab;
        qsa("[data-cust-tab]").forEach(function (b) {
          b.classList.toggle("active", b === tabBtn);
        });
        qs("#ordersTabPanel").hidden = target !== "orders";
        qs("#paymentsTabPanel").hidden = target !== "payments";
        qs("#loyaltyTabPanel").hidden = target !== "loyalty";
      });
    });

    function loadCustomerData() {
      Promise.all([
        apiCall("/api/loyalty/me"),
        apiCall("/api/orders"),
        apiCall("/api/payments/me"),
        apiCall("/api/payments/config"),
      ]).then(function (results) {
        var loyRes = results[0];
        var ordRes = results[1];
        var payRes = results[2];
        var cfgRes = results[3];

        if (cfgRes && cfgRes.ok) ordersPaymentConfig = cfgRes.data;
        if (loyRes.ok) renderLoyaltyDashboard(loyRes.data);

        if (!ordRes.ok) {
          if (ordRes.status === 401) {
            window.location.href = "login.html?next=orders.html";
            return;
          }
          container.innerHTML =
            "<p>Could not load order history right now.</p>";
        } else {
          var orders = ordRes.data.orders || [];
          if (!orders.length) {
            container.innerHTML =
              '<div class="menu-empty">' +
              "  <h3>No orders yet</h3>" +
              '  <p class="para m-auto">Once you place an order, it will appear here with payment &amp; loyalty details.</p>' +
              '  <a href="menu.html" class="btn mt-one-half">Browse Menu</a>' +
              "</div>";
          } else {
            container.innerHTML = orders
              .map(function (order) {
                var created = new Date(order.createdAt).toLocaleString();
                var canUploadProof =
                  (order.paymentMethod === "esewa_qr" ||
                    order.paymentMethod === "bank_qr") &&
                  (order.paymentStatus === "Pending" ||
                    order.paymentStatus === "Rejected" ||
                    order.paymentStatus === "Failed");
                var canRetryGateway =
                  order.paymentMethod === "esewa_gateway" &&
                  (order.paymentStatus === "Pending" ||
                    order.paymentStatus === "Failed") &&
                  ordersPaymentConfig &&
                  ordersPaymentConfig.esewaGatewayEnabled;

                var itemsHtml = (order.items || [])
                  .map(function (item) {
                    return (
                      '<div class="summary-item-row">' +
                      "  <span>" +
                      item.quantity +
                      " &times; " +
                      escapeHtml(item.itemName) +
                      " (" +
                      formatMrp(item.unitPriceNpr) +
                      ")</span>" +
                      "  <strong>" +
                      formatMrp(item.lineTotalNpr) +
                      "</strong>" +
                      "</div>"
                    );
                  })
                  .join("");

                var proofFormHtml = canUploadProof
                  ? '<form class="proof-upload-inline" data-upload-proof-form="' +
                    order.paymentId +
                    '">' +
                    '  <div class="flex between" style="gap:0.5rem;">' +
                    "    <strong>Upload Payment Proof (" +
                    escapeHtml(paymentMethodLabel(order.paymentMethod)) +
                    ")</strong>" +
                    '    <button type="button" class="btn-xs btn-neutral" data-show-order-qr="' +
                    escapeHtml(order.paymentMethod) +
                    '" data-qr-amount="' +
                    order.totalNpr +
                    '"><i class="fa-solid fa-qrcode"></i> View Merchant QR</button>' +
                    "  </div>" +
                    '  <div class="proof-upload-inline-grid" style="margin-top:0.6rem;">' +
                    '    <div><label style="font-size:0.85rem;">Transaction ID</label><input type="text" name="transactionId" placeholder="Enter Tx ID" required style="width:100%;height:2.6rem;padding:0 0.7rem;border:1px solid #ddd;border-radius:0.6rem;"></div>' +
                    '    <div><label style="font-size:0.85rem;">Screenshot (JPG/PNG/WEBP)</label><input type="file" name="proof" accept="image/jpeg,image/png,image/webp" required></div>' +
                    '    <button type="submit" class="btn btn-sm">Submit Proof</button>' +
                    "  </div>" +
                    "</form>"
                  : "";

                return (
                  '<article class="order-card">' +
                  '  <div class="order-card-head">' +
                  "    <div>" +
                  "      <h3>Order #" +
                  escapeHtml(order.orderNumber) +
                  "</h3>" +
                  '      <small style="color:#666;">Placed on ' +
                  escapeHtml(created) +
                  "</small>" +
                  "    </div>" +
                  '    <div class="flex gap-2">' +
                  (order.tokenEarned
                    ? '<span class="token-pill"><i class="fa-solid fa-coins"></i> +1 Token</span>'
                    : "") +
                  '      <span class="status-badge ' +
                  statusClass(order.paymentStatus) +
                  '">Payment: ' +
                  escapeHtml(order.paymentStatus) +
                  "</span>" +
                  '      <span class="status-badge">Order: ' +
                  escapeHtml(order.status) +
                  "</span>" +
                  "    </div>" +
                  "  </div>" +
                  '  <div class="order-card-meta">' +
                  "    <div><strong>Customer:</strong> " +
                  escapeHtml(order.customerName) +
                  " (" +
                  escapeHtml(order.customerPhone) +
                  ")</div>" +
                  "    <div><strong>Address:</strong> " +
                  escapeHtml(order.deliveryAddress) +
                  "</div>" +
                  "    <div><strong>Method:</strong> " +
                  escapeHtml(paymentMethodLabel(order.paymentMethod)) +
                  (order.transactionId
                    ? " (Tx: " + escapeHtml(order.transactionId) + ")"
                    : "") +
                  "</div>" +
                  "  </div>" +
                  (order.paymentStatus === "Paid"
                    ? '<div class="alert alert-success" style="margin-top:0.8rem;margin-bottom:0;"><strong>Payment Confirmed:</strong> Thank you! Your payment has been verified.</div>'
                    : "") +
                  (order.rejectionReason
                    ? '<div class="alert alert-error" style="margin-top:0.8rem;margin-bottom:0;"><strong>Payment Issue:</strong> ' +
                      escapeHtml(order.rejectionReason) +
                      "</div>"
                    : "") +
                  '  <div class="order-card-items">' +
                  itemsHtml +
                  '    <div class="cart-totals-row" style="margin-top:0.5rem;"><span>Original Amount</span><span>' +
                  formatMrp(order.originalAmountNpr) +
                  "</span></div>" +
                  (order.discountAmountNpr > 0
                    ? '<div class="cart-totals-row" style="color:#1b5e20;font-weight:700;"><span>Loyalty Reward Applied (' +
                      escapeHtml(order.redeemedRewardCode || "") +
                      ")</span><span>- " +
                      formatMrp(order.discountAmountNpr) +
                      "</span></div>"
                    : "") +
                  '    <div class="cart-totals-row total"><span>Final Amount</span><span>' +
                  formatMrp(order.totalNpr) +
                  "</span></div>" +
                  "  </div>" +
                  proofFormHtml +
                  '  <div class="flex gap-2 mt-one-half no-print">' +
                  '    <button type="button" class="btn-outline btn-sm" data-receipt-order="' +
                  order.id +
                  '"><i class="fa-solid fa-receipt"></i> Printable / Download Receipt</button>' +
                  (canRetryGateway
                    ? '<button type="button" class="btn btn-sm" data-retry-esewa="' +
                      order.paymentId +
                      '">Pay via eSewa Gateway</button>'
                    : "") +
                  (order.hasProof
                    ? '<a class="btn-outline btn-sm" href="' +
                      apiOrigin() +
                      "/api/payments/" +
                      order.paymentId +
                      '/proof" target="_blank" rel="noopener">View Proof</a>'
                    : "") +
                  "  </div>" +
                  "</article>"
                );
              })
              .join("");
          }
        }

        if (paymentsBox && payRes.ok) {
          var pays = payRes.data.payments || [];
          if (!pays.length) {
            paymentsBox.innerHTML = "<p>No payment records yet.</p>";
          } else {
            paymentsBox.innerHTML =
              '<div class="table-wrap"><table class="data-table"><thead><tr><th>Order</th><th>Method</th><th>Status</th><th>Original</th><th>Discount</th><th>Paid / Payable</th><th>Tx ID</th><th>Proof</th><th>Receipt</th></tr></thead><tbody>' +
              pays
                .map(function (p) {
                  return (
                    "<tr>" +
                    "<td>#" +
                    escapeHtml(p.orderNumber) +
                    "</td>" +
                    "<td>" +
                    escapeHtml(paymentMethodLabel(p.paymentMethod)) +
                    "</td>" +
                    '<td><span class="status-badge ' +
                    statusClass(p.status) +
                    '">' +
                    escapeHtml(p.status) +
                    "</span></td>" +
                    "<td>" +
                    formatMrp(p.originalAmountNpr) +
                    "</td>" +
                    "<td>" +
                    (p.discountAmountNpr > 0
                      ? "- " + formatMrp(p.discountAmountNpr)
                      : "-") +
                    "</td>" +
                    "<td><strong>" +
                    formatMrp(p.amountNpr) +
                    "</strong></td>" +
                    "<td>" +
                    escapeHtml(p.transactionId || "-") +
                    "</td>" +
                    "<td>" +
                    (p.proofCount > 0
                      ? '<a class="auth-link" href="' +
                        apiOrigin() +
                        "/api/payments/" +
                        p.id +
                        '/proof" target="_blank" rel="noopener">View</a>'
                      : "-") +
                    "</td>" +
                    '<td><button type="button" class="btn-xs btn-neutral" data-receipt-order="' +
                    p.orderId +
                    '">Receipt</button></td>' +
                    "</tr>"
                  );
                })
                .join("") +
              "</tbody></table></div>";
          }
        }
      });
    }

    document.addEventListener("click", function (e) {
      var receiptBtn = e.target.closest("[data-receipt-order]");
      if (receiptBtn) {
        openReceiptModal(Number(receiptBtn.dataset.receiptOrder));
        return;
      }
      var qrBtn = e.target.closest("[data-show-order-qr]");
      if (qrBtn) {
        var method = qrBtn.dataset.showOrderQr;
        var amt = Number(qrBtn.dataset.qrAmount || 0);
        var cfgMap =
          (ordersPaymentConfig && ordersPaymentConfig.qrConfigs) || {};
        openQrZoomModal(method, cfgMap[method] || {}, amt);
        return;
      }
      var retryBtn = e.target.closest("[data-retry-esewa]");
      if (retryBtn) {
        var pid = Number(retryBtn.dataset.retryEsewa);
        retryBtn.disabled = true;
        retryBtn.textContent = "Connecting to eSewa...";
        apiCall("/api/payments/" + pid + "/esewa/initiate", "POST").then(
          function (gwRes) {
            if (gwRes.ok && gwRes.data && gwRes.data.formUrl) {
              submitEsewaGatewayForm(gwRes.data.formUrl, gwRes.data.fields);
              return;
            }
            retryBtn.disabled = false;
            retryBtn.textContent = "Pay via eSewa Gateway";
            notify(
              (gwRes.data && gwRes.data.message) ||
                "Could not start eSewa payment.",
            );
          },
        );
      }
    });

    document.addEventListener("submit", function (e) {
      var proofForm = e.target.closest("[data-upload-proof-form]");
      if (!proofForm) return;
      e.preventDefault();
      var paymentId = Number(proofForm.dataset.uploadProofForm);
      var fd = new FormData(proofForm);
      var btn = qs("button[type=submit]", proofForm);
      btn.disabled = true;
      btn.textContent = "Uploading...";

      formDataCall("/api/payments/" + paymentId + "/proof", fd).then(
        function (res) {
          btn.disabled = false;
          btn.textContent = "Submit Proof";
          notify(res.data.message || "Done");
          if (res.ok) loadCustomerData();
        },
      );
    });

    var ready =
      window.khajaAuth && window.khajaAuth.sessionReady
        ? window.khajaAuth.sessionReady
        : Promise.resolve(null);
    ready.then(function (user) {
      if (user) loadCustomerData();
    });
  }

  /* ------------------------------------------------------------------
     7. FOOTER INFO MODALS (Privacy, Help Center, FAQs, Terms)
  ------------------------------------------------------------------ */
  (function initInfoModals() {
    var content = {
      privacy: {
        title: "Privacy Policy",
        paragraphs: [
          "Khaja Adda collects only the details needed to run your account, verify payments, manage loyalty tokens, and deliver your orders.",
          "Passwords are hashed on our server using bcrypt and are never stored in plain text. Payment proofs are restricted to the order owner and authorized admins.",
        ],
      },
      help: {
        title: "Help Center",
        paragraphs: [
          "For eSewa QR or Bank QR orders, upload your payment screenshot and Transaction ID so our admin team can verify it quickly.",
          "You can track payment status, printable receipts, and loyalty tokens under My Orders & Rewards.",
        ],
      },
      faqs: {
        title: "Frequently Asked Questions",
        paragraphs: [
          "How do loyalty tokens work? You earn 1 loyalty token for every completed and paid order of MRP: Rs. 5,000 or more. Collecting 6 tokens unlocks an 80% discount reward!",
          "What payment methods are accepted? You can pay via eSewa QR, Bank QR (Nabil Bank), or Cash on Delivery (COD).",
        ],
      },
      terms: {
        title: "Terms and Conditions",
        paragraphs: [
          "All menu prices are listed in Nepali Rupees (MRP). Each unlocked loyalty reward can be redeemed once.",
          "QR payments remain in Verification Pending until confirmed by an authorized admin.",
        ],
      },
    };

    document.addEventListener("click", function (e) {
      var trigger = e.target.closest("[data-info-modal]");
      if (!trigger) return;
      var info = content[trigger.dataset.infoModal];
      if (!info) return;

      var backdrop = document.createElement("div");
      backdrop.className = "info-modal-backdrop";
      backdrop.innerHTML =
        '<div class="info-modal" role="dialog" aria-modal="true">' +
        '  <div class="info-modal-head">' +
        "    <h3>" +
        escapeHtml(info.title) +
        "</h3>" +
        '    <button type="button" class="cart-close-btn" aria-label="Close">&times;</button>' +
        "  </div>" +
        '  <div class="info-modal-body">' +
        info.paragraphs
          .map(function (p) {
            return "<p>" + escapeHtml(p) + "</p>";
          })
          .join("") +
        "  </div>" +
        "</div>";
      document.body.appendChild(backdrop);

      function close() {
        backdrop.remove();
      }
      qs(".cart-close-btn", backdrop).addEventListener("click", close);
      backdrop.addEventListener("click", function (ev) {
        if (ev.target === backdrop) close();
      });
    });
  })();

  initHomePage();
  initMenuPage();
  initNewsletter();
  initCheckoutPage();
  initOrdersPage();
})();
