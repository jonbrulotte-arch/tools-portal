import { ToolHelpLink } from "@/components/help/tool-help-link";
import { requireTool } from "@/lib/rbac";
import { prisma } from "@/lib/prisma";
import { ToolIcon } from "@/components/tool-icon";
import { WALMART_COMMS_SETTINGS, WALMART_COMMS_TOOL } from "@/lib/walmart-comms/access";
import { WalmartCommsNav } from "./tool-nav";

export default async function WalmartCommsLayout({ children }: { children: React.ReactNode }) {
  const user = await requireTool(WALMART_COMMS_TOOL);
  const tool = await prisma.tool.findUnique({ where: { slug: WALMART_COMMS_TOOL } });
  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="h-12 w-12 rounded-lg bg-blue-50 flex items-center justify-center">
            <ToolIcon name={tool?.icon ?? "BellRing"} className="h-6 w-6 text-blue-600" />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-gray-900">{tool?.name ?? "Walmart MP Comms Manager"}</h1>
            <p className="text-sm text-gray-500 mt-1">{tool?.description}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <WalmartCommsNav canManage={user.can(WALMART_COMMS_SETTINGS)} />
          <ToolHelpLink user={user} toolSlug={WALMART_COMMS_TOOL} />
        </div>
      </div>
      {children}
    </div>
  );
}
