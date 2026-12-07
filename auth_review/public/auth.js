/* ====================================================================
   auth.js - Khaja Adda authentication (front-end part)

   Talks to the Express API in /routes/auth.js. The browser NEVER stores
   passwords or tokens: the server keeps the login in a session and only
   sends the browser an HttpOnly cookie that JavaScript cannot read.

   Sections
     1. Settings & small helpers
     2. API wrapper 
     3. Validation rules (mirror of the server rules)
     4. Form UI helpers (errors, alerts, show/hide password, strength)
     5. Navbar: show user's name / Sign in button, logout
     6. Page handlers: login, register, forgot/reset password
   ==================================================================== */
(function () {
  "use strict";

  /* ------------------------------------------------------------------
     1. SETTINGS & SMALL HELPERS
  ------------------------------------------------------------------ */
  var isLocalStaticDev =
    window.location.protocol !== "file:" &&
    (window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1") &&
    window.location.port !== "3000";
  var API_ORIGIN = isLocalStaticDev
    ? window.location.protocol + "//" + window.location.hostname + ":3000"
    : "";
  var API = API_ORIGIN + "/api/auth";
  var HOME_PAGE = "index.html";
  var ALLOWED_NEXT_PAGES = ["index.html", "menu.html", "checkout.html", "orders.html", "admin.html"];
  var PROTECTED_PAGES = ["checkout", "orders", "admin"];
  var page = document.body.dataset.page || "home"; // set on <body> of each page

  function getSafeNextPage() {
    var next = new URLSearchParams(window.location.search).get("next");
    return ALLOWED_NEXT_PAGES.indexOf(next) !== -1 ? next : HOME_PAGE;
  }

  function $(selector, root) {
    return (root || document).querySelector(selector);
  }

  function toast(message) {
    var el = document.createElement("div");
    el.className = "toast";
    el.setAttribute("role", "status");
    el.textContent = message; // textContent (not innerHTML) = safe from XSS
    document.body.appendChild(el);
    setTimeout(function () {
      el.remove();
    }, 3000);
  }

  /* ------------------------------------------------------------------
     2. API WRAPPER
     Always resolves to { ok, status, data } - never throws.
  ------------------------------------------------------------------ */
  function requestApi(fullUrl, method, body) {
    if (window.location.protocol === "file:") {
      return Promise.resolve({
        ok: false,
        status: 0,
        data: {
          message:
            "Open this app from http://localhost:3000 (not as a local file).",
        },
      });
    }

    var httpMethod = method || "GET";
    var options = {
      method: httpMethod,
      credentials: isLocalStaticDev ? "include" : "same-origin",
      headers: { "Content-Type": "application/json" },
    };
    if (httpMethod !== "GET") options.body = JSON.stringify(body || {});

    return fetch(fullUrl, options)
      .then(function (res) {
        var contentType = res.headers.get("content-type") || "";
        if (
          !res.ok &&
          (res.status === 404 || res.status === 405) &&
          contentType.indexOf("application/json") === -1
        ) {
          return {
            ok: false,
            status: res.status,
            data: {
              message:
                "Authentication server not reached. Start the Node server (npm start) and open http://localhost:3000.",
            },
          };
        }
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
          data: {
            message: isLocalStaticDev
              ? "Cannot reach the Node server at http://" +
                window.location.hostname +
                ":3000. Run npm start and try again."
              : "Cannot reach the server. Check your connection and try again.",
          },
        };
      });
  }

  function api(path, method, body) {
    return requestApi(API + path, method, body);
  }

  function requestFormData(fullUrl, formData) {
    if (window.location.protocol === "file:") {
      return Promise.resolve({
        ok: false,
        status: 0,
        data: {
          message:
            "Open this app from http://localhost:3000 (not as a local file).",
        },
      });
    }
    return fetch(fullUrl, {
      method: "POST",
      credentials: isLocalStaticDev ? "include" : "same-origin",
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

  /* ------------------------------------------------------------------
     3. VALIDATION RULES (the server checks the same rules again)
  ------------------------------------------------------------------ */
  var rules = {
    fullName: function (v) {
      v = v.trim().replace(/\s+/g, " ");
      if (!v) return "Full name is required.";
      if (
        !/^[A-Za-z\u00C0-\u024F\u0900-\u097F][A-Za-z\u00C0-\u024F\u0900-\u097F\s.'-]{1,59}$/.test(
          v,
        )
      )
        return "Enter a valid name (2-60 letters).";
      return "";
    },
    email: function (v) {
      v = v.trim();
      if (!v) return "Email address is required.";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) return "Enter a valid email address.";
      return "";
    },
    identifier: function (v) {
      v = v.trim();
      if (!v) return "Email or phone number is required.";
      var normalized = v.indexOf("@") !== -1 ? v : v.replace(/[\s-]/g, "");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$|^(\+977)?(97|98)\d{8}$/.test(normalized)) return "Enter a valid email or Nepali mobile number.";
      return "";
    },
    phone: function (v) {
      v = v.replace(/[\s-]/g, "");
      if (!v) return "Phone number is required.";
      if (!/^(\+977)?(97|98)\d{8}$/.test(v))
        return "Enter a valid mobile number, e.g. 98XXXXXXXX.";
      return "";
    },
    password: function (v) {
      if (!v) return "Password is required.";
      if (v.length < 8) return "Password must be at least 8 characters.";
      if (v.length > 72) return "Password is too long (max 72 characters).";
      if (!/[a-z]/.test(v) || !/[A-Z]/.test(v) || !/\d/.test(v))
        return "Use at least one uppercase letter, one lowercase letter and one number.";
      return "";
    },
    loginPassword: function (v) {
      return v ? "" : "Password is required.";
    },
  };

  // 0-4 score used by the strength bar
  function passwordScore(v) {
    var score = 0;
    if (v.length >= 8) score++;
    if (/[a-z]/.test(v) && /[A-Z]/.test(v)) score++;
    if (/\d/.test(v)) score++;
    if (/[^A-Za-z0-9]/.test(v) || v.length >= 12) score++;
    return v ? Math.max(score, 1) : 0;
  }

  /* ------------------------------------------------------------------
     4. FORM UI HELPERS
  ------------------------------------------------------------------ */
  function setFieldError(input, message) {
    var box = $("#" + input.id + "Error");
    if (box) box.textContent = message || "";
    input.classList.toggle("invalid", !!message);
    input.classList.toggle("valid", !message && input.value !== "");
    input.setAttribute("aria-invalid", message ? "true" : "false");
  }

  function showAlert(form, type, message) {
    var box = $(".alert-box", form);
    if (!box) return;
    box.className = "alert-box alert alert-" + type;
    box.textContent = message;
    box.hidden = false;
  }

  function clearAlert(form) {
    var box = $(".alert-box", form);
    if (box) box.hidden = true;
  }

  function setLoading(button, loading, loadingText) {
    if (loading) {
      button.dataset.label = button.textContent;
      button.textContent = loadingText;
    } else {
      button.textContent = button.dataset.label || button.textContent;
    }
    button.disabled = loading;
  }

  // Validate one field and show its message. Returns true when valid.
  function checkField(input, ruleName, extra) {
    var message = rules[ruleName](input.value);
    if (!message && extra) message = extra();
    setFieldError(input, message);
    return !message;
  }

  // Show server-side field errors ({ email: "..." }) under the right inputs.
  function showServerErrors(form, errors) {
    Object.keys(errors || {}).forEach(function (name) {
      var input = form.elements[name];
      if (input) setFieldError(input, errors[name]);
      else if (name === "identifier" && form.elements.identifier) setFieldError(form.elements.identifier, errors[name]);
    });
    var first = $(".invalid", form);
    if (first) first.focus();
  }

  // Eye button: switches an input between type="password" and type="text"
  function initPasswordToggles() {
    document.querySelectorAll(".toggle-password").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var input = document.getElementById(btn.dataset.target);
        var show = input.type === "password";
        input.type = show ? "text" : "password";
        btn.setAttribute(
          "aria-label",
          show ? "Hide password" : "Show password",
        );
        btn.setAttribute("aria-pressed", String(show));
        btn.querySelector("i").className = show
          ? "fa-solid fa-eye-slash"
          : "fa-solid fa-eye";
      });
    });
  }

  function initStrengthMeter(input) {
    var bar = $("#passwordStrength");
    var text = $("#passwordStrengthText");
    if (!bar) return;
    var labels = ["", "Weak", "Fair", "Good", "Strong"];
    input.addEventListener("input", function () {
      var level = passwordScore(input.value);
      bar.dataset.level = level;
      text.textContent = level ? "Password strength: " + labels[level] : "";
    });
  }

  /* ------------------------------------------------------------------
     5. NAVBAR: who is logged in? (runs on every page)
  ------------------------------------------------------------------ */
  function renderNavbar(user) {
    var signInBtn = $("#signInBtn");
    var mobileSignIn = $("#mobileSignIn");
    var userMenu = $("#userMenu");
    var mobileUser = $("#mobileUser");
    if (!userMenu) return;

    var loggedIn = !!user;
    if (signInBtn) signInBtn.hidden = loggedIn;
    if (mobileSignIn) mobileSignIn.hidden = loggedIn;
    userMenu.hidden = !loggedIn;
    if (mobileUser) mobileUser.hidden = !loggedIn;

    if (loggedIn) {
      var firstName = ((user.fullName || "").trim().split(/\s+/)[0]) || "User";
      $("#userName").textContent = firstName;
      $("#userAvatar").textContent = firstName.charAt(0).toUpperCase();
      $("#mobileUserName").textContent = user.fullName || firstName;

      var dropdown = $("#userDropdown");
      if (dropdown) {
        var existingAdmin = dropdown.querySelector("[data-admin-link]");
        if (user.role === "admin" && !existingAdmin) {
          var a = document.createElement("a");
          a.href = "admin.html";
          a.setAttribute("data-admin-link", "1");
          a.innerHTML = '<i class="fa-solid fa-shield-halved"></i> Admin Dashboard';
          dropdown.insertBefore(a, dropdown.firstChild);
        } else if (user.role !== "admin" && existingAdmin) {
          existingAdmin.remove();
        }
      }
      if (mobileUser) {
        var mobAdmin = mobileUser.querySelector("[data-admin-link]");
        if (user.role === "admin" && !mobAdmin) {
          var ma = document.createElement("a");
          ma.href = "admin.html";
          ma.className = "auth-link";
          ma.setAttribute("data-admin-link", "1");
          ma.textContent = "Admin Dashboard";
          mobileUser.insertBefore(ma, mobileUser.querySelector("button[data-logout]"));
        } else if (user.role !== "admin" && mobAdmin) {
          mobAdmin.remove();
        }
      }
    }
  }

  function initUserDropdown() {
    var btn = $("#userBtn");
    var dropdown = $("#userDropdown");
    if (!btn || !dropdown) return;

    function setOpen(open) {
      dropdown.hidden = !open;
      btn.setAttribute("aria-expanded", String(open));
    }
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      setOpen(dropdown.hidden);
    });
    document.addEventListener("click", function () {
      setOpen(false);
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") setOpen(false);
    });
  }

  function initLogout() {
    document.querySelectorAll("[data-logout]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        api("/logout", "POST").then(function (result) {
          renderNavbar(null);
          if (!result.ok) {
            toast(result.data.message || "Could not log out.");
            return;
          }
          // Pages that need a login redirect to home; public pages just update.
          if (PROTECTED_PAGES.indexOf(page) !== -1)
            window.location.href = HOME_PAGE;
          else if (page !== "home" && page !== "menu")
            window.location.href = HOME_PAGE;
          else toast("You have been logged out.");
        });
      });
    });
  }

  // Ask the server who we are. Logged-in users do not need login/register pages;
  // protected pages redirect unauthenticated visitors to login.
  var currentUser = null;
  function loadSession() {
    return api("/me").then(function (result) {
      var user = result.ok ? result.data.user : null;
      currentUser = user;
      renderNavbar(user);
      var authPages = ["login", "register"];
      if (user && authPages.indexOf(page) !== -1) {
        window.location.replace(getSafeNextPage());
      } else if (!user && PROTECTED_PAGES.indexOf(page) !== -1) {
        var nextFile = page + ".html";
        window.location.replace("login.html?next=" + encodeURIComponent(nextFile));
      } else if (page === "admin" && user && user.role !== "admin") {
        window.location.replace(HOME_PAGE);
      }
      return user;
    });
  }

  /* ------------------------------------------------------------------
     6. PAGE HANDLERS
  ------------------------------------------------------------------ */

  /* ---- LOGIN ---- */
  function initLoginPage() {
    var form = $("#loginForm");
    if (!form) return;
    var identifier = form.elements.identifier;
    var password = form.elements.password;
    var button = $("button[type=submit]", form);

    // Message passed from other pages (e.g. after registering / resetting).
    var params = new URLSearchParams(window.location.search);
    if (params.get("registered"))
      showAlert(
        form,
        "success",
        "Account created! Log in with your email or phone and password.",
      );
    if (params.get("reset"))
      showAlert(
        form,
        "success",
        "Password updated. Log in with your new password.",
      );

    identifier.addEventListener("blur", function () {
      checkField(identifier, "identifier");
    });

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      clearAlert(form);

      var ok = checkField(identifier, "identifier");
      ok = checkField(password, "loginPassword") && ok;
      if (!ok) {
        var firstBad = $(".invalid", form);
        if (firstBad) firstBad.focus();
        return;
      }

      setLoading(button, true, "Logging in...");
      api("/login", "POST", {
        identifier: identifier.value,
        password: password.value,
      }).then(function (result) {
        if (result.ok) {
          showAlert(
            form,
            "success",
            result.data.message || "Login successful. Redirecting...",
          );
          setTimeout(function () {
            window.location.href = getSafeNextPage();
          }, 700);
          return;
        }
        setLoading(button, false);
        showAlert(
          form,
          "error",
          result.data.message || "Login failed. Please try again.",
        );
        password.value = "";
        setFieldError(password, "");
        showServerErrors(form, result.data.errors);
      });
    });
  }

  /* ---- REGISTER ---- */
  function initRegisterPage() {
    var form = $("#registerForm");
    if (!form) return;
    var f = form.elements;
    var button = $("button[type=submit]", form);

    var confirmMatches = function () {
      return f.password.value === f.confirmPassword.value
        ? ""
        : "Passwords do not match.";
    };

    initStrengthMeter(f.password);

    // Live feedback when the user leaves a field
    f.fullName.addEventListener("blur", function () {
      checkField(f.fullName, "fullName");
    });
    f.email.addEventListener("blur", function () {
      checkField(f.email, "email");
    });
    f.phone.addEventListener("blur", function () {
      checkField(f.phone, "phone");
    });
    f.password.addEventListener("blur", function () {
      checkField(f.password, "password");
    });
    f.confirmPassword.addEventListener("input", function () {
      if (f.confirmPassword.value) {
        setFieldError(f.confirmPassword, confirmMatches());
      }
    });

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      clearAlert(form);

      var ok = checkField(f.fullName, "fullName");
      ok = checkField(f.email, "email") && ok;
      ok = checkField(f.phone, "phone") && ok;
      ok = checkField(f.password, "password") && ok;
      var confirmMsg = f.confirmPassword.value
        ? confirmMatches()
        : "Please confirm your password.";
      setFieldError(f.confirmPassword, confirmMsg);
      ok = !confirmMsg && ok;
      if (!ok) {
        var firstBad = $(".invalid", form);
        if (firstBad) firstBad.focus();
        return;
      }

      setLoading(button, true, "Creating account...");
      api("/register", "POST", {
        fullName: f.fullName.value,
        email: f.email.value,
        phone: f.phone.value,
        password: f.password.value,
        confirmPassword: f.confirmPassword.value,
      }).then(function (result) {
        if (result.ok) {
          showAlert(
            form,
            "success",
            result.data.message + " Redirecting to login...",
          );
          setTimeout(function () {
            window.location.href = "login.html?registered=1";
          }, 1200);
          return;
        }
        setLoading(button, false);
        showAlert(
          form,
          "error",
          result.data.message || "Registration failed. Please try again.",
        );
        showServerErrors(form, result.data.errors); // e.g. duplicate email
      });
    });
  }

  /* ---- FORGOT / RESET PASSWORD (one page, two modes) ---- */
  function initForgotPage() {
    var requestForm = $("#forgotForm");
    var resetForm = $("#resetForm");
    if (!requestForm || !resetForm) return;

    var token = new URLSearchParams(window.location.search).get("token");
    requestForm.hidden = !!token;
    resetForm.hidden = !token;

    // Mode 1: ask for a reset link
    var email = requestForm.elements.email;
    var requestBtn = $("button[type=submit]", requestForm);
    requestForm.addEventListener("submit", function (e) {
      e.preventDefault();
      clearAlert(requestForm);
      if (!checkField(email, "email")) {
        email.focus();
        return;
      }

      setLoading(requestBtn, true, "Sending...");
      api("/forgot-password", "POST", { email: email.value }).then(
        function (result) {
          setLoading(requestBtn, false);
          showAlert(
            requestForm,
            result.ok ? "success" : "error",
            result.data.message || "Something went wrong.",
          );
          var devBox = $("#devResetBox");
          if (devBox) {
            if (result.ok && result.data && result.data.devResetUrl) {
              var devLink = $("#devResetLink");
              if (devLink) {
                devLink.href = result.data.devResetUrl;
                devLink.textContent = "Open password reset link";
              }
              devBox.hidden = false;
            } else {
              devBox.hidden = true;
            }
          }
        },
      );
    });

    // Mode 2: choose a new password (link contains ?token=...)
    var f = resetForm.elements;
    var resetBtn = $("button[type=submit]", resetForm);
    initStrengthMeter(f.password);
    resetForm.addEventListener("submit", function (e) {
      e.preventDefault();
      clearAlert(resetForm);

      var ok = checkField(f.password, "password");
      var confirmMsg = f.confirmPassword.value
        ? f.password.value === f.confirmPassword.value
          ? ""
          : "Passwords do not match."
        : "Please confirm your password.";
      setFieldError(f.confirmPassword, confirmMsg);
      if (!ok || confirmMsg) {
        var firstBad = $(".invalid", resetForm);
        if (firstBad) firstBad.focus();
        return;
      }

      setLoading(resetBtn, true, "Saving...");
      api("/reset-password", "POST", {
        token: token,
        password: f.password.value,
        confirmPassword: f.confirmPassword.value,
      }).then(function (result) {
        if (result.ok) {
          window.location.href = "login.html?reset=1";
          return;
        }
        setLoading(resetBtn, false);
        showAlert(
          resetForm,
          "error",
          result.data.message || "Could not reset your password.",
        );
        showServerErrors(resetForm, result.data.errors);
      });
    });
  }

  /* ------------------------------------------------------------------
     START
  ------------------------------------------------------------------ */
  initUserDropdown();
  initLogout();
  initPasswordToggles();
  var sessionPromise = loadSession();
  initLoginPage();
  initRegisterPage();
  initForgotPage();

  window.khajaAuth = {
    request: function (apiPath, method, body) {
      return requestApi(API_ORIGIN + apiPath, method, body);
    },
    requestFormData: function (apiPath, formData) {
      return requestFormData(API_ORIGIN + apiPath, formData);
    },
    apiOrigin: API_ORIGIN,
    sessionReady: sessionPromise,
    getUser: function () {
      return currentUser;
    },
    toast: toast,
  };
})();
