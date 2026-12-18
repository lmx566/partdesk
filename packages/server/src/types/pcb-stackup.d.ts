declare module 'pcb-stackup' {
  export interface StackupInputLayer {
    filename: string;
    gerber: string;
  }

  export interface StackupSideResult {
    svg: string;
    viewBox: [number, number, number, number];
    units: 'mm' | 'in';
    width: number;
    height: number;
  }

  export interface StackupResult {
    top: StackupSideResult;
    bottom: StackupSideResult;
    layers: Array<{
      filename: string;
      type: string | null;
      side: string | null;
    }>;
  }

  export default function pcbStackup(
    layers: StackupInputLayer[],
    options?: Record<string, unknown>
  ): Promise<StackupResult>;
}
