/* ====================================================================
   admin.js - Khaja Adda Admin Payment, Loyalty & QR Management
   ==================================================================== */
(function () {
  "use strict";

  if (document.body.dataset.page !== "admin") return;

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

  function api(path, method, body) {
    return window.khajaAuth.request(path, method, body);
  }

  function notify(msg) {
    window.khajaAuth.toast(msg);
  }

  function methodLabel(m) {
    var map = {
      esewa_qr: "eSewa QR",
      esewa_gateway: "eSewa Gateway",
      bank_qr: "Bank QR",
      cash_on_delivery: "Cash on Delivery",
    };
    return map[m] || m;
  }

  function statusClass(status) {
    return (
      "status-" + String(status || "pending").toLowerCase().replace(/\s+/g, "-")
    );
  }

  qsa("[data-admin-tab]").forEach(function (tabBtn) {
    tabBtn.addEventListener("click", function () {
      var t = tabBtn.dataset.adminTab;
      qsa("[data-admin-tab]").forEach(function (b) {
        b.classList.toggle("active", b === tabBtn);
      });
      qs("#adminPaymentsPanel").hidden = t !== "payments";
      qs("#adminLoyaltyPanel").hidden = t !== "loyalty";
      qs("#adminQrPanel").hidden = t !== "qr";
    });
  });

  var paymentsCache = new Map();

  function loadSummary() {
    api("/api/admin/summary").then(function (res) {
      if (!res.ok || !res.data.summary) return;
      var s = res.data.summary;
      qs("#adminSummaryGrid").innerHTML =
        '<div class="kpi-card"><span>Paid Revenue</span><strong>' +
        formatMrp(s.paidRevenueNpr) +
        "</strong></div>" +
        '<div class="kpi-card"><span>QR Verification Pending</span><strong>' +
        s.verificationPendingCount +
        "</strong></div>" +
        '<div class="kpi-card"><span>COD Pending Collection</span><strong>' +
        s.codPendingCount +
        "</strong></div>" +
        '<div class="kpi-card"><span>Loyalty Discounts Used</span><strong>' +
        formatMrp(s.paidDiscountsNpr) +
        "</strong></div>" +
        '<div class="kpi-card"><span>Loyalty Tokens Issued</span><strong>' +
        s.totalTokensIssued +
        "</strong></div>" +
        '<div class="kpi-card"><span>Rewards (Avail / Used)</span><strong>' +
        s.availableRewardsCount +
        " / " +
        s.redeemedRewardsCount +
        "</strong></div>";

      var mbWrap = qs("#adminMethodBreakdownGrid");
      if (mbWrap && Array.isArray(res.data.methodBreakdown)) {
        mbWrap.innerHTML = res.data.methodBreakdown.length
          ? res.data.methodBreakdown
              .map(function (m) {
                return (
                  '<div class="method-breakdown-card">' +
                  "<h4>" +
                  escapeHtml(methodLabel(m.paymentMethod)) +
                  "</h4>" +
                  "<p><strong>Orders:</strong> " +
                  m.totalCount +
                  " &bull; <strong>Paid:</strong> " +
                  m.paidCount +
                  (m.verificationPendingCount > 0
                    ? " &bull; <strong>Pending Review:</strong> " +
                      m.verificationPendingCount
                    : "") +
                  "<br><strong>Paid Total:</strong> " +
                  formatMrp(m.paidAmountNpr) +
                  "</p></div>"
                );
              })
              .join("")
          : "";
      }

      var gwStatus = qs("#adminEsewaGatewayStatus");
      if (gwStatus && res.data.esewaGateway) {
        if (res.data.esewaGateway.configured) {
          gwStatus.innerHTML =
            '<span class="status-badge status-paid">Configured (' +
            escapeHtml(res.data.esewaGateway.env.toUpperCase()) +
            ")</span> Official eSewa ePay v2 merchant gateway is active at checkout.";
        } else {
          gwStatus.innerHTML =
            '<span class="status-badge status-pending">Not Configured (Using Manual eSewa QR Verification)</span> Set <code>ESEWA_ENV</code>, <code>ESEWA_PRODUCT_CODE</code>, and <code>ESEWA_SECRET_KEY</code> in <code>auth_review/.env</code> when ready to enable live eSewa ePay v2 redirect.';
        }
      }
    });
  }

  function loadPayments() {
    var f = qs("#adminPaymentFilters");
    var params = new URLSearchParams();
    if (f) {
      ["method", "status", "dateFrom", "dateTo", "q"].forEach(function (k) {
        var val = f.elements[k] && f.elements[k].value.trim();
        if (val && val !== "all") params.set(k, val);
      });
      if (f.elements.discountOnly && f.elements.discountOnly.checked) {
        params.set("discountOnly", "true");
      }
    }
    var url = "/api/admin/payments" + (params.toString() ? "?" + params.toString() : "");

    api(url).then(function (res) {
      var wrap = qs("#adminPaymentsTableWrap");
      var txWrap = qs("#adminTxHistoryWrap");
      if (!res.ok) {
        wrap.innerHTML =
          '<p style="padding:1.5rem;">' +
          escapeHtml(res.data.message || "Could not load payments.") +
          "</p>";
        return;
      }

      var payments = res.data.payments || [];
      paymentsCache.clear();
      payments.forEach(function (p) {
        paymentsCache.set(p.id, p);
      });
      if (!payments.length) {
        wrap.innerHTML = '<p style="padding:1.5rem;">No payments match filters.</p>';
      } else {
        wrap.innerHTML =
          '<table class="data-table"><thead><tr><th>Order</th><th>Customer</th><th>Method</th><th>Amounts</th><th>Tx ID / Proof</th><th>Status</th><th>Actions</th></tr></thead><tbody>' +
          payments
            .map(function (p) {
              var actions = "";
              if (
                (p.paymentMethod === "esewa_qr" || p.paymentMethod === "bank_qr") &&
                p.status === "Verification Pending"
              ) {
                actions +=
                  '<button type="button" class="btn-xs btn-verify" data-pay-action="verify" data-pay-id="' +
                  p.id +
                  '">Verify &amp; Mark Paid</button>' +
                  '<button type="button" class="btn-xs btn-reject" data-pay-action="reject" data-pay-id="' +
                  p.id +
                  '">Reject</button>';
              } else if (
                p.paymentMethod === "cash_on_delivery" &&
                p.status === "Pending"
              ) {
                actions +=
                  '<button type="button" class="btn-xs btn-verify" data-pay-action="confirm_cod" data-pay-id="' +
                  p.id +
                  '">Confirm COD Paid</button>' +
                  '<button type="button" class="btn-xs btn-reject" data-pay-action="fail" data-pay-id="' +
                  p.id +
                  '">Mark Failed</button>';
              } else if (p.status === "Pending") {
                actions +=
                  '<button type="button" class="btn-xs btn-reject" data-pay-action="fail" data-pay-id="' +
                  p.id +
                  '">Mark Failed</button>';
              } else if (p.status === "Paid") {
                if (p.orderStatus !== "completed") {
                  actions +=
                    '<button type="button" class="btn-xs btn-neutral" data-complete-order="' +
                    p.orderId +
                    '">Complete Order</button>';
                }
                actions +=
                  '<button type="button" class="btn-xs btn-neutral" data-pay-action="refund" data-pay-id="' +
                  p.id +
                  '">Refund</button>';
              }

              return (
                "<tr>" +
                "<td><strong>#" +
                escapeHtml(p.orderNumber) +
                "</strong><br><small>Order: " +
                escapeHtml(p.orderStatus) +
                "</small><br><small>" +
                escapeHtml(new Date(p.createdAt).toLocaleString()) +
                "</small></td>" +
                "<td>" +
                escapeHtml(p.customerName) +
                "<br><small>" +
                escapeHtml(p.customerEmail) +
                "</small><br><small>" +
                escapeHtml(p.customerPhone) +
                "</small></td>" +
                "<td>" +
                escapeHtml(methodLabel(p.paymentMethod)) +
                (p.redeemedRewardCode
                  ? "<br><small style='color:#1b5e20;'>Reward: " +
                    escapeHtml(p.redeemedRewardCode) +
                    "</small>"
                  : "") +
                "</td>" +
                "<td>Orig: " +
                formatMrp(p.originalAmountNpr) +
                "<br>Disc: " +
                (p.discountAmountNpr > 0
                  ? "- " + formatMrp(p.discountAmountNpr)
                  : "-") +
                "<br><strong>Final: " +
                formatMrp(p.amountNpr) +
                "</strong></td>" +
                "<td>" +
                escapeHtml(p.transactionId || "-") +
                (p.hasProof
                  ? '<br><button type="button" class="btn-xs btn-neutral" style="margin-top:0.3rem;" data-preview-proof="' +
                    p.id +
                    '">View Screenshot</button>'
                  : "") +
                "</td>" +
                '<td><span class="status-badge ' +
                statusClass(p.status) +
                '">' +
                escapeHtml(p.status) +
                "</span>" +
                (p.tokenEarned
                  ? '<br><span class="token-pill" style="margin-top:0.35rem;">+1 Token</span>'
                  : "") +
                (p.rejectionReason
                  ? '<br><small style="color:#a4261c;">' +
                    escapeHtml(p.rejectionReason) +
                    "</small>"
                  : "") +
                "</td>" +
                '<td><div class="action-btn-group">' +
                (actions || "-") +
                "</div></td>" +
                "</tr>"
              );
            })
            .join("") +
          "</tbody></table>";
      }

      var tx = res.data.transactions || [];
      if (txWrap) {
        txWrap.innerHTML = tx.length
          ? '<table class="data-table"><thead><tr><th>Order</th><th>Event</th><th>Transition</th><th>Amount</th><th>Ref</th><th>Actor</th><th>Time</th></tr></thead><tbody>' +
            tx
              .map(function (t) {
                return (
                  "<tr><td>#" +
                  escapeHtml(t.orderNumber) +
                  "</td><td>" +
                  escapeHtml(t.eventType) +
                  "</td><td>" +
                  escapeHtml((t.previousStatus || "-") + " -> " + t.newStatus) +
                  "</td><td>" +
                  formatMrp(t.amountNpr) +
                  "</td><td>" +
                  escapeHtml(t.referenceId || "-") +
                  "</td><td>" +
                  escapeHtml(t.actorName || "System") +
                  "</td><td>" +
                  escapeHtml(new Date(t.createdAt).toLocaleString()) +
                  "</td></tr>"
                );
              })
              .join("") +
            "</tbody></table>"
          : '<p style="padding:1.2rem;">No audit logs yet.</p>';
      }
    });
  }

  function loadLoyaltyAdmin() {
    api("/api/admin/loyalty").then(function (res) {
      if (!res.ok) return;
      var s = res.data.settings;
      var sf = qs("#adminLoyaltySettingsForm");
      if (sf && s) {
        sf.elements.minOrderAmountNpr.value = s.minOrderAmountNpr;
        sf.elements.tokensRequiredForReward.value = s.tokensRequiredForReward;
        sf.elements.discountPercent.value = s.discountPercent;
        sf.elements.rewardValidityDays.value = s.rewardValidityDays;
        sf.elements.isActive.checked = Boolean(s.isActive);
      }

      var reqCount = s ? s.tokensRequiredForReward : 6;
      var custWrap = qs("#adminLoyaltyCustomersWrap");
      custWrap.innerHTML =
        '<table class="data-table"><thead><tr><th>Customer</th><th>Email / Phone</th><th>Current Cycle</th><th>Total Tokens</th><th>Available Rewards</th><th>Redeemed</th></tr></thead><tbody>' +
        (res.data.customers || [])
          .map(function (c) {
            return (
              "<tr><td><strong>" +
              escapeHtml(c.fullName) +
              "</strong></td><td>" +
              escapeHtml(c.email) +
              "<br><small>" +
              escapeHtml(c.phone) +
              "</small></td><td>" +
              c.activeCycleTokens +
              " / " +
              reqCount +
              "</td><td>" +
              c.totalTokens +
              "</td><td>" +
              c.availableRewards +
              "</td><td>" +
              c.redeemedRewards +
              "</td></tr>"
            );
          })
          .join("") +
        "</tbody></table>";

      var rwWrap = qs("#adminRewardsWrap");
      var rewards = res.data.rewards || [];
      rwWrap.innerHTML = rewards.length
        ? '<table class="data-table"><thead><tr><th>Code</th><th>Customer</th><th>Discount</th><th>Status</th><th>Unlocked</th><th>Redeemed / Action</th></tr></thead><tbody>' +
          rewards
            .map(function (r) {
              return (
                "<tr><td><strong>" +
                escapeHtml(r.rewardCode) +
                "</strong></td><td>" +
                escapeHtml(r.customerName) +
                " (" +
                escapeHtml(r.customerEmail) +
                ")</td><td>" +
                r.discountPercent +
                '% Off</td><td><span class="status-badge">' +
                escapeHtml(r.status) +
                "</span></td><td>" +
                escapeHtml(new Date(r.unlockedAt).toLocaleString()) +
                "</td><td>" +
                (r.redeemedAt
                  ? escapeHtml(new Date(r.redeemedAt).toLocaleString())
                  : r.status === "available"
                    ? '<button type="button" class="btn-xs btn-reject" data-revoke-reward="' +
                      r.id +
                      '">Revoke</button>'
                    : "-") +
                "</td></tr>"
              );
            })
            .join("") +
          "</tbody></table>"
        : '<p style="padding:1.2rem;">No loyalty rewards unlocked yet.</p>';

      var thWrap = qs("#adminTokenHistoryWrap");
      var tokens = res.data.tokens || [];
      var redemptions = res.data.redemptions || [];
      thWrap.innerHTML =
        '<table class="data-table"><thead><tr><th>Type</th><th>Order</th><th>Customer</th><th>Amount / Discount</th><th>Date</th></tr></thead><tbody>' +
        tokens
          .map(function (t) {
            return (
              "<tr><td><strong>+1 Token</strong></td><td>#" +
              escapeHtml(t.orderNumber) +
              "</td><td>" +
              escapeHtml(t.customerName) +
              "</td><td>Eligible: " +
              formatMrp(t.eligibleAmountNpr) +
              "</td><td>" +
              escapeHtml(new Date(t.createdAt).toLocaleString()) +
              "</td></tr>"
            );
          })
          .join("") +
        redemptions
          .map(function (rd) {
            return (
              "<tr><td><strong>Redeemed (" +
              escapeHtml(rd.rewardCode) +
              ")</strong></td><td>#" +
              escapeHtml(rd.orderNumber) +
              "</td><td>" +
              escapeHtml(rd.customerName) +
              "</td><td>Orig: " +
              formatMrp(rd.originalAmountNpr) +
              " / Disc: -" +
              formatMrp(rd.discountAmountNpr) +
              " / Final: " +
              formatMrp(rd.finalAmountNpr) +
              "</td><td>" +
              escapeHtml(new Date(rd.redeemedAt).toLocaleString()) +
              "</td></tr>"
            );
          })
          .join("") +
        "</tbody></table>";
    });
  }

  function loadQrConfigs() {
    api("/api/payments/config").then(function (res) {
      if (!res.ok || !res.data.qrConfigs) return;
      var q = res.data.qrConfigs;
      if (q.esewa_qr) {
        var ef = qs("#adminEsewaQrForm");
        ef.elements.merchantName.value = q.esewa_qr.merchantName || "";
        ef.elements.accountLabel.value = q.esewa_qr.accountLabel || "";
        ef.elements.bankName.value = q.esewa_qr.bankName || "";
        ef.elements.instructions.value = q.esewa_qr.instructions || "";
        qs("#adminEsewaQrPreview").src =
          apiOrigin() + q.esewa_qr.qrImagePath + "?t=" + Date.now();
      }
      if (q.bank_qr) {
        var bf = qs("#adminBankQrForm");
        bf.elements.merchantName.value = q.bank_qr.merchantName || "";
        bf.elements.bankName.value = q.bank_qr.bankName || "";
        bf.elements.accountLabel.value = q.bank_qr.accountLabel || "";
        bf.elements.instructions.value = q.bank_qr.instructions || "";
        qs("#adminBankQrPreview").src =
          apiOrigin() + q.bank_qr.qrImagePath + "?t=" + Date.now();
      }
    });
  }

  function refreshAll() {
    loadSummary();
    loadPayments();
    loadLoyaltyAdmin();
    loadQrConfigs();
  }

  var filtersForm = qs("#adminPaymentFilters");
  if (filtersForm) {
    filtersForm.addEventListener("change", loadPayments);
    qs("#filterQuery", filtersForm).addEventListener("input", loadPayments);
  }

  var quickFilters = qs("#adminQuickFilters");
  if (quickFilters && filtersForm) {
    quickFilters.addEventListener("click", function (e) {
      var pill = e.target.closest("[data-quick-filter]");
      if (!pill) return;
      qsa("[data-quick-filter]", quickFilters).forEach(function (b) {
        b.classList.toggle("active", b === pill);
      });
      var key = pill.dataset.quickFilter;
      filtersForm.elements.method.value = "all";
      filtersForm.elements.status.value = "all";
      if (filtersForm.elements.discountOnly) {
        filtersForm.elements.discountOnly.checked = false;
      }
      if (key === "verification_pending") {
        filtersForm.elements.status.value = "Verification Pending";
      } else if (key === "esewa_qr" || key === "bank_qr" || key === "cash_on_delivery") {
        filtersForm.elements.method.value = key;
      } else if (key === "discounts" && filtersForm.elements.discountOnly) {
        filtersForm.elements.discountOnly.checked = true;
      }
      loadPayments();
    });
  }

  var refreshBtn = qs("#adminRefreshBtn");
  if (refreshBtn) refreshBtn.addEventListener("click", refreshAll);

  function executePayAction(id, action, reason, note) {
    return api("/api/admin/payments/" + id + "/verify", "POST", {
      action: action,
      reason: reason || "",
      note: note || "",
      completeOrder: true,
    }).then(function (res) {
      notify(res.data.message || "Updated");
      if (res.ok && res.data.loyaltyResult && res.data.loyaltyResult.awarded) {
        notify(
          res.data.loyaltyResult.unlockedReward
            ? "Customer earned +1 token and unlocked 80% Reward!"
            : "Customer earned +1 Loyalty Token!",
        );
      }
      refreshAll();
      return res;
    });
  }

  function openReasonModal(id, action, titleLabel) {
    var backdrop = document.createElement("div");
    backdrop.className = "info-modal-backdrop";
    backdrop.innerHTML =
      '<div class="info-modal" role="dialog" aria-modal="true">' +
      '  <div class="info-modal-head"><h3>' +
      escapeHtml(titleLabel) +
      '</h3><button type="button" class="cart-close-btn">&times;</button></div>' +
      '  <form id="adminReasonForm" class="auth-form">' +
      '    <div class="field">' +
      '      <label for="adminActionReason">' +
      (action === "reject" ? "Rejection Reason (required)" : "Reason / Note") +
      "</label>" +
      '      <textarea id="adminActionReason" rows="3" placeholder="Enter details for audit log & customer notice..."' +
      (action === "reject" ? " required" : "") +
      "></textarea>" +
      "    </div>" +
      '    <div class="flex gap-2">' +
      '      <button type="submit" class="btn btn-sm">' +
      escapeHtml(titleLabel) +
      "</button>" +
      '      <button type="button" class="btn-outline btn-sm" data-cancel-modal>Cancel</button>' +
      "    </div>" +
      "  </form>" +
      "</div>";
    document.body.appendChild(backdrop);

    function close() {
      backdrop.remove();
    }
    qs(".cart-close-btn", backdrop).addEventListener("click", close);
    qs("[data-cancel-modal]", backdrop).addEventListener("click", close);
    backdrop.addEventListener("click", function (ev) {
      if (ev.target === backdrop) close();
    });
    qs("#adminReasonForm", backdrop).addEventListener("submit", function (ev) {
      ev.preventDefault();
      var reasonVal = qs("#adminActionReason", backdrop).value.trim();
      if (action === "reject" && !reasonVal) {
        notify("Rejection reason is required.");
        return;
      }
      executePayAction(id, action, reasonVal, reasonVal).then(function (res) {
        if (res.ok) close();
      });
    });
  }

  document.addEventListener("click", function (e) {
    var previewBtn = e.target.closest("[data-preview-proof]");
    if (previewBtn) {
      var pid = Number(previewBtn.dataset.previewProof);
      var pay = paymentsCache.get(pid);
      var backdrop = document.createElement("div");
      backdrop.className = "info-modal-backdrop";
      backdrop.innerHTML =
        '<div class="info-modal" role="dialog" aria-modal="true">' +
        '  <div class="info-modal-head"><h3>Payment Proof Review</h3><button type="button" class="cart-close-btn">&times;</button></div>' +
        (pay
          ? '<p style="font-size:0.96rem;margin-bottom:0.75rem;"><strong>Order:</strong> #' +
            escapeHtml(pay.orderNumber) +
            " &bull; <strong>Customer:</strong> " +
            escapeHtml(pay.customerName) +
            "<br><strong>Method:</strong> " +
            escapeHtml(methodLabel(pay.paymentMethod)) +
            " &bull; <strong>Tx ID:</strong> " +
            escapeHtml(pay.transactionId || "-") +
            " &bull; <strong>Payable:</strong> " +
            formatMrp(pay.amountNpr) +
            "</p>"
          : "") +
        '  <div style="text-align:center;"><img src="' +
        apiOrigin() +
        "/api/payments/" +
        pid +
        "/proof?t=" +
        Date.now() +
        '" alt="Payment Proof" style="max-height:60vh;border-radius:0.8rem;"></div>' +
        (pay && pay.status === "Verification Pending"
          ? '<div class="flex gap-2 mt-one-half" style="justify-content:center;">' +
            '  <button type="button" class="btn-xs btn-verify" id="modalVerifyProofBtn">Verify &amp; Mark Paid</button>' +
            '  <button type="button" class="btn-xs btn-reject" id="modalRejectProofBtn">Reject Payment</button>' +
            "</div>"
          : "") +
        "</div>";
      document.body.appendChild(backdrop);
      qs(".cart-close-btn", backdrop).addEventListener("click", function () {
        backdrop.remove();
      });
      backdrop.addEventListener("click", function (ev) {
        if (ev.target === backdrop) backdrop.remove();
      });
      var verifyModalBtn = qs("#modalVerifyProofBtn", backdrop);
      if (verifyModalBtn) {
        verifyModalBtn.addEventListener("click", function () {
          verifyModalBtn.disabled = true;
          executePayAction(pid, "verify", "", "Verified after screenshot inspection").then(
            function (res) {
              if (res.ok) backdrop.remove();
            },
          );
        });
      }
      var rejectModalBtn = qs("#modalRejectProofBtn", backdrop);
      if (rejectModalBtn) {
        rejectModalBtn.addEventListener("click", function () {
          backdrop.remove();
          openReasonModal(pid, "reject", "Reject QR Payment");
        });
      }
      return;
    }

    var actionBtn = e.target.closest("[data-pay-action]");
    if (actionBtn) {
      var action = actionBtn.dataset.payAction;
      var id = Number(actionBtn.dataset.payId);
      if (action === "reject" || action === "fail" || action === "refund") {
        var title =
          action === "reject"
            ? "Reject QR Payment"
            : action === "fail"
              ? "Mark Payment Failed"
              : "Mark Payment Refunded";
        openReasonModal(id, action, title);
        return;
      }
      actionBtn.disabled = true;
      executePayAction(id, action, "", "");
      return;
    }

    var revokeBtn = e.target.closest("[data-revoke-reward]");
    if (revokeBtn) {
      var rid = Number(revokeBtn.dataset.revokeReward);
      revokeBtn.disabled = true;
      api("/api/admin/loyalty/rewards/" + rid + "/revoke", "POST").then(
        function (res) {
          notify(res.data.message || "Updated");
          refreshAll();
        },
      );
      return;
    }

    var completeBtn = e.target.closest("[data-complete-order]");
    if (completeBtn) {
      var oid = Number(completeBtn.dataset.completeOrder);
      completeBtn.disabled = true;
      api("/api/admin/orders/" + oid + "/complete", "POST").then(function (res) {
        notify(res.data.message || "Order completed");
        refreshAll();
      });
    }
  });

  var loyaltyForm = qs("#adminLoyaltySettingsForm");
  if (loyaltyForm) {
    loyaltyForm.addEventListener("submit", function (e) {
      e.preventDefault();
      var box = qs(".alert-box", loyaltyForm);
      box.hidden = true;
      api("/api/admin/loyalty/settings", "POST", {
        minOrderAmountNpr: Number(loyaltyForm.elements.minOrderAmountNpr.value),
        tokensRequiredForReward: Number(
          loyaltyForm.elements.tokensRequiredForReward.value,
        ),
        discountPercent: Number(loyaltyForm.elements.discountPercent.value),
        rewardValidityDays: Number(
          loyaltyForm.elements.rewardValidityDays.value,
        ),
        isActive: loyaltyForm.elements.isActive.checked,
      }).then(function (res) {
        box.className =
          "alert-box alert alert-" + (res.ok ? "success" : "error");
        box.textContent = res.data.message || "Saved.";
        box.hidden = false;
        if (res.ok) refreshAll();
      });
    });
  }

  function wireQrForm(formId, method, previewImgId) {
    var f = qs("#" + formId);
    if (!f) return;
    var fileInput = f.elements.qrImage;
    var previewEl = qs("#" + previewImgId);
    if (fileInput && previewEl) {
      fileInput.addEventListener("change", function () {
        var file = fileInput.files && fileInput.files[0];
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function (ev) {
          previewEl.src = ev.target.result;
        };
        reader.readAsDataURL(file);
      });
    }

    f.addEventListener("submit", function (e) {
      e.preventDefault();
      var box = qs(".alert-box", f);
      box.hidden = true;
      var fd = new FormData(f);
      window.khajaAuth
        .requestFormData("/api/admin/qr/" + method, fd)
        .then(function (res) {
          box.className =
            "alert-box alert alert-" + (res.ok ? "success" : "error");
          box.textContent = res.data.message || "Updated.";
          box.hidden = false;
          if (res.ok) {
            if (fileInput) fileInput.value = "";
            loadQrConfigs();
          }
        });
    });
  }

  wireQrForm("adminEsewaQrForm", "esewa_qr", "adminEsewaQrPreview");
  wireQrForm("adminBankQrForm", "bank_qr", "adminBankQrPreview");

  window.khajaAuth.sessionReady.then(function (user) {
    if (user && user.role === "admin") {
      refreshAll();
    }
  });
})();
