import { router } from "./router.mjs";
import * as endpoint0 from "../marvell-admin/functions/admin-auth.mjs";
import * as endpoint1 from "../marvell-admin/functions/admin-notifications.mjs";
import * as endpoint2 from "../marvell-admin/functions/admin-order-actions.mjs";
import * as endpoint3 from "../marvell-admin/functions/admin-orders.mjs";
import * as endpoint4 from "../marvell-admin/functions/admin-sales.mjs";
import * as endpoint5 from "../marvell-admin/functions/admin-staff.mjs";
import * as endpoint6 from "../marvell-admin/functions/admin-stock.mjs";
import * as endpoint7 from "../marvell-admin/functions/admin-bca.mjs";

import * as endpoint8 from "../marvell-admin/functions/admin-content.mjs";
import * as endpoint9 from "../marvell-admin/functions/admin-media.mjs";
import * as endpoint10 from "../marvell-admin/functions/admin-settings.mjs";
import * as setup from "./setup.mjs";

export const adminApi = router([endpoint0, endpoint1, endpoint2, endpoint3, endpoint4, endpoint5, endpoint6, endpoint7, endpoint8, endpoint9, endpoint10, setup], true);

export default { fetch: adminApi };
