"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useReducedMotion, useScroll, useTransform } from "framer-motion";

export function ContainerScroll({
  titleComponent,
  children,
}: {
  titleComponent: ReactNode;
  children: ReactNode;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const [mobile, setMobile] = useState(
    () => typeof window !== "undefined" && window.innerWidth <= 768,
  );
  useEffect(() => {
    const query = window.matchMedia("(max-width: 768px)");
    const update = () => setMobile(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  const { scrollYProgress } = useScroll({
    target: containerRef,
    offset: ["start 90%", "center 48%"],
  });
  const rotate = useTransform(scrollYProgress, [0, 1], mobile ? [24, 0] : [34, 0]);
  const scale = useTransform(scrollYProgress, [0, 1], mobile ? [0.88, 1] : [0.92, 1]);
  const translate = useTransform(scrollYProgress, [0, 1], [0, -56]);

  return (
    <div
      ref={containerRef}
      className="relative flex h-[46rem] items-center justify-center px-2 py-8 md:h-[58rem] md:px-12 md:py-20"
    >
      <div className="relative w-full" style={{ perspective: "800px" }}>
        <motion.header
          className="mx-auto max-w-5xl text-center"
          style={{ y: reduce ? -56 : translate }}
        >
          {titleComponent}
        </motion.header>
        <motion.div
          className="interface-frame relative mx-auto -mt-8 w-full max-w-5xl rounded-[24px] border-2 border-[#2b3530] bg-[#141816] p-2 md:h-[38rem]"
          style={{
            rotateX: reduce ? 0 : rotate,
            scale: reduce ? 1 : scale,
            transformOrigin: "center bottom",
            willChange: "transform",
          }}
        >
          <div className="h-full w-full overflow-hidden rounded-[15px] bg-[#0e1110]">
            {children}
          </div>
        </motion.div>
      </div>
    </div>
  );
}
