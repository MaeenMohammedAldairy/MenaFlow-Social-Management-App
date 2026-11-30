import { Router, type IRouter } from "express";
import aiRouter from "./ai";
import accessRouter from "./access";
import socialRouter from "./social";
import whatsappMessagesRouter from "./whatsapp-messages";
import whatsappContentAssociationsRouter from "./whatsapp-content-associations";
import whatsappSyncRouter from "./whatsapp-sync";
import metaRouter from "./meta";
import metaInboxRouter from "./meta-inbox";
import metaInboxRepliesRouter from "./meta-inbox-replies";
import metaAutoRepliesRouter from "./meta-auto-replies";
import metaWebhookRouter from "./meta-webhook";
import metaWebhookSubscriptionsRouter from "./meta-webhook-subscriptions";
import whatsappGroupsRouter from "./whatsapp-groups";
import postsRouter from "./posts";
import productsRouter from "./products";
import productPublishingRouter from "./product-publishing";
import accountDetailsRouter from "./account-details";
import workspacesRouter from "./workspaces";
import onboardingRouter from "./onboarding";
import whatsappAutoRepliesRouter from "./whatsapp-auto-replies";
import whatsappDirectInboxRouter from "./whatsapp-direct-inbox";
import subscriptionsRouter from "./subscriptions";
import ordersRouter from "./orders";
import ownerRouter from "./owner";
import plansRouter from "./plans";
import legalPagesRouter from "./legal-pages";
import pushNotificationsRouter from "./push-notifications";

const router: IRouter = Router();

router.use("/owner", ownerRouter);
// Public: the plan catalog carries no workspace data.
router.use(plansRouter);
// Public: legal pages are plain HTML so a store listing or Meta review has a
// stable URL. No workspace data, no auth, no JavaScript.
router.use(legalPagesRouter);
router.use(accessRouter);
router.use(socialRouter);
router.use(whatsappMessagesRouter);
router.use(whatsappContentAssociationsRouter);
router.use(whatsappSyncRouter);
router.use(whatsappAutoRepliesRouter);
router.use(whatsappDirectInboxRouter);
router.use(whatsappGroupsRouter);
router.use(metaRouter);
router.use(metaInboxRouter);
router.use(metaInboxRepliesRouter);
router.use(metaAutoRepliesRouter);
router.use(metaWebhookRouter);
router.use(metaWebhookSubscriptionsRouter);
router.use(aiRouter);
router.use(postsRouter);
router.use(productsRouter);
router.use(productPublishingRouter);
router.use(accountDetailsRouter);
router.use(workspacesRouter);
router.use(onboardingRouter);
router.use(subscriptionsRouter);
router.use(ordersRouter);
router.use(pushNotificationsRouter);

export default router;
