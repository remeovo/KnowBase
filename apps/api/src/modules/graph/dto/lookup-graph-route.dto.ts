import { IsIn, IsString, Matches } from 'class-validator';
import {
  DECLARED_ROUTE_KINDS,
  ROUTE_STABLE_ID,
  type DeclaredRouteKind,
} from '../../pipeline/kg/route-facts';

export class LookupGraphRouteDto {
  @IsString()
  @Matches(ROUTE_STABLE_ID)
  fromId!: string;

  @IsString()
  @Matches(ROUTE_STABLE_ID)
  toId!: string;

  @IsIn(DECLARED_ROUTE_KINDS)
  kind!: DeclaredRouteKind;
}
