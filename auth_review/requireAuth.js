// middleware/requireAuth.js
// Use this on any route that needs a logged-in user (cart checkout, orders...):
//   router.post('/orders', requireAuth, handler)
module.exports = function requireAuth(req, res, next) {
  if (req.session && req.session.user) return next();
  return res.status(401).json({ message: "Please log in to continue." });
};
