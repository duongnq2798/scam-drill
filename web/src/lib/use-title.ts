import { useEffect } from "react";
import { PRODUCT_NAME } from "@brand";

/** The tab title: the page, then the product. */
export function useTitle(page: string | null): void {
  useEffect(() => {
    document.title = page ? `${page} · ${PRODUCT_NAME}` : `${PRODUCT_NAME}: practice scam calls for your parent`;
  }, [page]);
}
