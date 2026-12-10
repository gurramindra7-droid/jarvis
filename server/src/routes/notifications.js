// In-app notifications for the signed-in user in the active company.
import { Router } from 'express';
import Notification from '../models/Notification.js';
import { authenticate } from '../middleware/auth.js';
import { isId, notFound } from '../utils/http.js';

const router = Router();
router.use(authenticate);

const mine = (req) => ({ user: req.ctx.user._id, company: req.ctx.company._id });

router.get('/', async (req, res) => {
  const filter = mine(req);
  if (req.query.unread === '1') filter.readAt = null;
  const [items, unread] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).limit(Math.min(Number(req.query.limit) || 30, 100)).lean(),
    Notification.countDocuments({ ...mine(req), readAt: null }),
  ]);
  res.json({
    unread,
    items: items.map((n) => ({ id: n._id, type: n.type, title: n.title, body: n.body, link: n.link, count: n.count, createdAt: n.createdAt, read: Boolean(n.readAt) })),
  });
});

router.post('/read-all', async (req, res) => {
  await Notification.updateMany({ ...mine(req), readAt: null }, { readAt: new Date() });
  res.json({ ok: true });
});

router.post('/:id/read', async (req, res) => {
  if (!isId(req.params.id)) throw notFound('Notification not found');
  const r = await Notification.updateOne({ _id: req.params.id, ...mine(req) }, { readAt: new Date() });
  if (!r.matchedCount) throw notFound('Notification not found');
  res.json({ ok: true });
});

export default router;
