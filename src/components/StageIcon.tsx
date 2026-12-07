import {
  Cpu,
  FolderOpen,
  HardDrive,
  Keyboard,
  Laptop,
  Layers,
  ListChecks,
  MemoryStick,
  Power,
  Settings,
  Terminal,
  TerminalSquare
} from 'lucide-react';
import { WorkflowStage } from '../data/nexosData';

interface StageIconProps {
  iconKey: WorkflowStage['iconKey'];
  className?: string;
}

export function StageIcon({ iconKey, className = 'w-5 h-5' }: StageIconProps) {
  switch (iconKey) {
    case 'power':
      return <Power className={className} />;
    case 'bios':
      return <Cpu className={className} />;
    case 'ram-load':
      return <MemoryStick className={className} />;
    case 'kernel-init':
      return <Settings className={className} />;
    case 'hardware-init':
      return <HardDrive className={className} />;
    case 'start-shell':
      return <TerminalSquare className={className} />;
    case 'prompt':
      return <Terminal className={className} />;
    case 'keyboard':
      return <Keyboard className={className} />;
    case 'process':
      return <ListChecks className={className} />;
    case 'memory':
      return <MemoryStick className={className} />;
    case 'filesystem':
      return <FolderOpen className={className} />;
    case 'kernel-core':
      return <Layers className={className} />;
    case 'execution':
      return <Laptop className={className} />;
    default:
      return <Cpu className={className} />;
  }
}
